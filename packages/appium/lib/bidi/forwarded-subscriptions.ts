import type {AppiumLogger, ErrorBiDiCommandResponse, StringRecord, SuccessBiDiCommandResponse} from '@appium/types';

import {classifyBidiEvent, declaredEvents, type EventRoute} from './event-routing.js';
import {type BidiUpstreamChannel, BidiUpstreamError} from './upstream.js';

type SendData = (data: string | Buffer, options?: {binary?: boolean}) => Promise<void>;
type BiDiResponse = SuccessBiDiCommandResponse | ErrorBiDiCommandResponse;
type RunLocal = (command: {id: number; method: string; params: StringRecord}) => Promise<BiDiResponse>;
interface Subscribe {
  kind: 'subscribe';
  id: number;
  channel?: string;
  params: StringRecord & {events: string[]};
}
interface Unsubscribe {
  kind: 'unsubscribe';
  id: number;
  channel?: string;
  params: StringRecord & {events?: string[]; subscriptions?: string[]; contexts?: string[]};
}
interface Owned {
  // id of the upstream partner (null: there is none, or it has been removed)
  partner: string | null;
  // the events of the upstream part, if the server has not returned an id for it; it is then removed by name
  partnerEvents?: string[];
  // what else the upstream part was subscribed with (contexts, userContexts)
  partnerScope?: StringRecord;
  // events of a subscribed module that were removed one by one, which the server then refuses to remove as a module
  partnerExcluded?: string[];
  channel?: string;
  // the user contexts that the subscription is scoped to
  userContexts?: string[];
  // ids of the subscriptions in the driver, one per set of contexts (empty: removed)
  driverIds: string[];
  // what the connection is subscribed to: event -> contexts
  events: Map<string, string[]>;
}

// the limit of the subscriptions that the driver keeps
const MAX_SUBSCRIPTIONS = 100;

/**
 * Handles `session.subscribe`/`session.unsubscribe` of a forwarded connection for the events that
 * Appium emits itself, and leaves everything else to the upstream server.
 */
export class ForwardedSubscriptions {
  // the subscriptions of this connection by their public id; the store of the driver is shared by the session
  private readonly owned = new Map<string, Owned>();
  // the commands change the same entries, so they run one after another
  private tail: Promise<void> = Promise.resolve();
  // subscriptions whose rollback has failed; they are removed again when the connection closes
  private readonly orphans: Owned[] = [];
  // forwarded subscriptions that the server gave no id; they are not owned, but removals by name affect them
  private readonly raw: Owned[] = [];
  // browser ids that a failed batch has removed upstream already, by batch, so that it can be sent again
  private readonly removedUpstream = new Map<string, Set<string>>();
  // by-name unsubscriptions that have been done upstream while the local part failed: request -> events
  private readonly removedByName = new Map<string, Set<string>>();
  // the events that have been subscribed again while a by-name unsubscription was running
  private readonly resubscribed: string[][] = [];
  private closed = false;

  constructor(
    private readonly upstream: BidiUpstreamChannel,
    private readonly runLocal: RunLocal,
    private readonly send: SendData,
    private readonly eventSources: () => object[],
    private readonly log: AppiumLogger,
  ) {}

  /**
   * @returns The handler of the command, or null if it must be forwarded untouched
   */
  plan(data: Buffer): (() => Promise<void>) | null {
    // a cheap check before parsing; a JSON escape may hide the name of the method
    if (!data.includes('session') && !data.includes('\\u')) {
      return null;
    }
    const command = this.parse(data);
    if (!command) {
      return null;
    }
    const declared = declaredEvents(this.eventSources());
    const split = (names: string[], localRoutes: EventRoute[] = ['local', 'both']) => ({
      local: names.filter((n) => localRoutes.includes(classifyBidiEvent(n, declared))),
      remote: names.filter((n) => classifyBidiEvent(n, declared) !== 'local'),
    });
    if (command.kind === 'subscribe') {
      // BaseDriver rejects user contexts, so only the upstream server gets the events it shares
      const {local, remote} = split(command.params.events, command.params.userContexts ? ['local'] : undefined);
      if (!local.length) {
        // forwarded as it is, and not waiting for the commands in progress
        this.restored(command.params.events);
        return null;
      }
      return this.serialized(() => this.subscribe(command, local, remote));
    }
    const {events, subscriptions} = command.params;
    if (subscriptions) {
      return subscriptions.some((id) => this.owned.has(id))
        ? this.serialized(() => this.unsubscribeIds(command, subscriptions))
        : null;
    }
    const {local, remote} = split(events as string[]);
    return local.length ? this.serialized(() => this.unsubscribeEvents(command, local, remote)) : null;
  }

  /**
   * @returns The channels (undefined: the default one) of the subscriptions of this connection that
   * cover the event; empty if there are none
   */
  channelsOf(method: string, context: string): (string | undefined)[] {
    const names = [method, method.split('.')[0]];
    const channels = new Set<string | undefined>();
    for (const {events, channel} of this.owned.values()) {
      if (names.some((n) => events.get(n)?.some((c) => c === '' || c === context))) {
        channels.add(channel);
      }
    }
    return [...channels];
  }

  /** Whether this connection has any subscription to the event, in whatever context */
  hasSubscription(method: string): boolean {
    const names = [method, method.split('.')[0]];
    return [...this.owned.values()].some(({events}) => names.some((n) => events.get(n)?.length));
  }

  /**
   * @returns What to do with the result of a command that is forwarded as it is, if it matters here
   */
  observe(data: Buffer): ((result: {subscription?: string} | undefined) => void) | undefined {
    const command = this.parse(data);
    if (command?.kind === 'subscribe') {
      return (result) => {
        if (typeof result?.subscription === 'string') {
          return;
        }
        const {events, ...scope} = command.params;
        this.raw.push({
          partner: null,
          partnerEvents: events,
          partnerScope: scope,
          channel: command.channel,
          driverIds: [],
          events: new Map(),
        });
        if (this.raw.length > MAX_SUBSCRIPTIONS) {
          this.raw.shift();
        }
      };
    }
    if (command?.kind === 'unsubscribe' && command.params.events) {
      const {events, contexts} = command.params;
      return () => this.dropPartnerEvents(events, command.channel, contexts);
    }
    return undefined;
  }

  /** Remove the local subscriptions that this connection has made, one by one */
  async dispose(): Promise<void> {
    this.closed = true;
    for (const entry of [...this.owned.values(), ...this.orphans]) {
      await this.removeLocal(entry);
    }
    this.owned.clear();
    this.orphans.length = 0;
    this.raw.length = 0;
  }

  private serialized(task: () => Promise<void>): () => Promise<void> {
    return async () => {
      const previous = this.tail;
      let release!: () => void;
      this.tail = new Promise<void>((resolve) => (release = resolve));
      await previous;
      try {
        await task();
      } finally {
        release();
      }
    };
  }

  private async subscribe(cmd: Subscribe, local: string[], remote: string[]): Promise<void> {
    // the driver checks the request as a whole, before it is split
    const invalid = checkNames({events: cmd.params.events, contexts: stringsOrUndefined(cmd.params.contexts)});
    if (invalid) {
      return await this.reply(cmd, invalidArgument(cmd.id, invalid));
    }
    const localRes = await this.runLocal({
      id: cmd.id,
      method: 'session.subscribe',
      params: {...cmd.params, events: local},
    });
    if (localRes.type === 'error') {
      return await this.reply(cmd, localRes);
    }
    const localId = (localRes.result as {subscription: string}).subscription;
    const contexts = Array.isArray(cmd.params.contexts) ? (cmd.params.contexts as string[]) : [''];
    const owned: Owned = {
      partner: null,
      channel: cmd.channel,
      userContexts: stringsOrUndefined(cmd.params.userContexts),
      driverIds: [localId],
      events: new Map(local.map((event) => [event, [...new Set(contexts)]])),
    };
    if (this.closed) {
      // the connection has gone while the subscription was being made, and dispose() has not seen it
      await this.removeLocal(owned);
      return;
    }
    this.owned.set(localId, owned);
    if (!remote.length) {
      this.pruneEmptied();
      return await this.reply(cmd, localRes);
    }
    let replied: Promise<void> | undefined;
    try {
      const res = (await this.upstream.execute(
        'session.subscribe',
        {...cmd.params, events: remote},
        () => {
          // written before the next upstream frame, which may already be an event of this subscription
          replied = this.reply(cmd, localRes);
        },
        cmd.channel,
      )) as {subscription?: string} | undefined;
      this.restored(remote);
      // the entry is gone if the connection closed meanwhile; the upstream partner goes with its socket
      if (this.owned.has(localId)) {
        // older servers (Chromedriver 133) do not return an id
        if (typeof res?.subscription === 'string') {
          owned.partner = res.subscription;
        } else {
          owned.partnerEvents = remote;
          owned.partnerScope = Object.fromEntries(Object.entries(cmd.params).filter(([key]) => key !== 'events'));
        }
      }
      this.pruneEmptied();
      await replied;
    } catch (err) {
      this.owned.delete(localId);
      if (await this.removeLocal(owned)) {
        this.orphans.push(owned);
      }
      await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
  }

  // Nothing is removed unless everything can be, and a failed request can be sent again as it was.
  private async unsubscribeIds(cmd: Unsubscribe, requested: string[]): Promise<void> {
    const invalid = checkNames({subscriptions: requested});
    if (invalid) {
      return await this.reply(cmd, invalidArgument(cmd.id, invalid));
    }
    const ids = [...new Set(requested)];
    const local = ids.filter((id) => this.owned.has(id));
    const rest = ids.filter((id) => !this.owned.has(id));
    const partnered = local
      .map((id) => this.owned.get(id) as Owned)
      .filter((entry) => entry.partner || entry.partnerEvents);
    // the state of a failed batch is for the same batch only
    const batch = JSON.stringify([...ids].sort());
    const removed = this.removedUpstream.get(batch) ?? new Set<string>();
    const sent = rest.filter((id) => !removed.has(id));
    try {
      // first, so that an unknown id leaves the partners alone; it is atomic upstream
      if (sent.length) {
        await this.upstream.execute('session.unsubscribe', {subscriptions: sent});
        sent.forEach((id) => removed.add(id));
        this.removedUpstream.set(batch, removed);
      }
      const failure = await this.removeUpstream(partnered);
      if (failure) {
        throw failure;
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    let failure: string | undefined;
    for (const id of local) {
      const entry = this.owned.get(id);
      if (!entry) {
        continue;
      }
      const failed = await this.removeLocal(entry);
      if (failed) {
        failure ??= failed;
      } else {
        entry.events.clear();
      }
    }
    // the ids stay known until all of them are removed, so that a failed request can be sent again
    if (!failure) {
      local.forEach((id) => this.owned.delete(id));
      this.removedUpstream.delete(batch);
    }
    await this.reply(cmd, failure ? unknownError(cmd.id, failure) : success(cmd.id));
  }

  private async unsubscribeEvents(cmd: Unsubscribe, local: string[], remote: string[]): Promise<void> {
    // the driver checks the request before it changes anything, and so must this
    const invalid = checkNames(cmd.params);
    if (invalid) {
      return await this.reply(cmd, invalidArgument(cmd.id, invalid));
    }
    // Upstream goes first, so that a rejected request changes nothing. If the local part fails then, the
    // events that were removed upstream are remembered, since the server rejects them the second time.
    const request = JSON.stringify([
      cmd.channel,
      [...local, ...remote].sort(),
      [...(cmd.params.contexts ?? [])].sort(),
    ]);
    const resubscribed: string[] = [];
    this.resubscribed.push(resubscribed);
    try {
      const done = this.removedByName.get(request);
      const toSend = remote.filter((event) => !done?.has(event));
      if (toSend.length) {
        await this.upstream.execute('session.unsubscribe', {...cmd.params, events: toSend}, undefined, cmd.channel);
        this.dropPartnerEvents(toSend, cmd.channel, cmd.params.contexts);
      }
      // Only the subscriptions of this connection and channel are touched, the store of the driver is shared;
      // the records change only once the driver does.
      const contexts = cmd.params.contexts ?? [''];
      let failure: string | undefined;
      for (const entry of this.owned.values()) {
        if (entry.channel !== cmd.channel) {
          continue;
        }
        const next = new Map(entry.events);
        let changed = false;
        for (const event of local) {
          const before = next.get(event);
          if (!before) {
            continue;
          }
          const remaining = before.filter((context) => !contexts.includes(context));
          changed ||= remaining.length < before.length;
          if (remaining.length) {
            next.set(event, remaining);
          } else {
            next.delete(event);
          }
        }
        if (!changed) {
          continue;
        }
        const failed = await (next.size ? this.renewLocal(entry, next) : this.removeLocal(entry));
        if (failed) {
          failure ??= failed;
        } else {
          entry.events = next;
        }
      }
      const left = new Set(remote.filter((event) => !resubscribed.some((name) => overlap(name, event))));
      if (failure && left.size) {
        this.removedByName.set(request, left);
      } else {
        this.removedByName.delete(request);
      }
      await this.reply(cmd, failure ? unknownError(cmd.id, failure) : success(cmd.id));
    } catch (err) {
      await this.reply(cmd, toErrorResponse(cmd.id, err));
    } finally {
      this.resubscribed.splice(this.resubscribed.indexOf(resubscribed), 1);
    }
  }

  // the upstream parts that have no id lose the events that were removed by name
  private dropPartnerEvents(names: string[], channel: string | undefined, contexts?: string[]): void {
    for (const entry of this.upstreamParts()) {
      if (entry.channel !== channel || !entry.partnerEvents) {
        continue;
      }
      if (contexts && !scopeOf(entry).every((context) => contexts.includes(context))) {
        continue;
      }
      const events = entry.partnerEvents;
      const left = events.filter((e) => !names.some((name) => name === e || name === e.split('.')[0]));
      const excluded = (entry.partnerExcluded ?? []).filter((e) => !names.includes(e.split('.')[0]));
      for (const name of names) {
        if (name.includes('.') && events.includes(name.split('.')[0]) && !excluded.includes(name)) {
          excluded.push(name);
        }
      }
      entry.partnerEvents = left.length ? left : undefined;
      entry.partnerExcluded = left.length && excluded.length ? excluded : undefined;
    }
    this.raw.splice(0, this.raw.length, ...this.raw.filter((entry) => entry.partnerEvents));
  }

  private upstreamParts(): Owned[] {
    return [...this.owned.values(), ...this.raw];
  }

  // the events may be back upstream, so what a failed unsubscription has removed there is not gone any more
  private restored(names: string[]): void {
    for (const [request, done] of this.removedByName) {
      [...done].filter((event) => names.some((name) => overlap(name, event))).forEach((event) => done.delete(event));
      if (!done.size) {
        this.removedByName.delete(request);
      }
    }
    this.resubscribed.forEach((list) => list.push(...names));
  }

  // the driver evicts its emptied subscriptions when it needs the slot, so does this
  private pruneEmptied(): void {
    if (this.owned.size <= MAX_SUBSCRIPTIONS) {
      return;
    }
    for (const [id, entry] of this.owned) {
      if (!entry.events.size && !entry.driverIds.length && !entry.partner && !entry.partnerEvents) {
        this.owned.delete(id);
        return;
      }
    }
  }

  /**
   * @returns The failure of the driver, if it could not remove a subscription; its id is then kept,
   * so that it can be tried again
   */
  private async removeLocal(entry: Owned): Promise<string | undefined> {
    const failed: string[] = [];
    let failure: string | undefined;
    for (const id of entry.driverIds) {
      const res = await this.runLocal({id: 0, method: 'session.unsubscribe', params: {subscriptions: [id]}});
      // the id is unknown to the driver if it is gone already
      if (res.type === 'error' && res.error !== 'invalid argument') {
        this.log.debug(`Could not remove subscription ${id}: ${res.message}`);
        failed.push(id);
        failure ??= res.message;
      }
    }
    entry.driverIds = failed;
    return failure;
  }

  /**
   * Replace the subscriptions in the driver by ones for exactly the events and contexts given, one for
   * each set of contexts, so that the driver holds no more pairs than needed.
   *
   * @returns The failure of the driver, if any
   */
  private async renewLocal(entry: Owned, events: Map<string, string[]>): Promise<string | undefined> {
    const failed = await this.removeLocal(entry);
    if (failed) {
      return failed;
    }
    try {
      const groups = new Map<string, {names: string[]; contexts: string[]}>();
      for (const [event, contexts] of events) {
        const key = JSON.stringify([...contexts].sort());
        const group = groups.get(key) ?? {names: [], contexts};
        group.names.push(event);
        groups.set(key, group);
      }
      let failure: string | undefined;
      for (const {names, contexts} of groups.values()) {
        failure = await this.subscribeLocal(entry, names, contexts);
        if (failure) {
          break;
        }
      }
      if (!failure) {
        return undefined;
      }
      // The driver may have no slot for all the groups, so keep what was there in one subscription.
      const lists = [...events.values()];
      const contexts = lists.some((list) => list.includes('')) ? [''] : [...new Set(lists.flat())];
      return (await this.removeLocal(entry)) ?? (await this.subscribeLocal(entry, [...events.keys()], contexts));
    } finally {
      if (this.closed) {
        // the connection has gone meanwhile, and dispose() has not seen the new subscriptions
        await this.removeLocal(entry);
      }
    }
  }

  private async subscribeLocal(entry: Owned, events: string[], contexts: string[]): Promise<string | undefined> {
    const res = await this.runLocal({
      id: 0,
      method: 'session.subscribe',
      params: {
        events,
        ...(contexts.includes('') ? {} : {contexts}),
        ...(entry.userContexts ? {userContexts: entry.userContexts} : {}),
      },
    });
    if (res.type === 'error') {
      this.log.debug(`Could not renew a subscription: ${res.message}`);
      return res.message;
    }
    entry.driverIds.push((res.result as {subscription: string}).subscription);
    return undefined;
  }

  /**
   * Remove the upstream partners of the entries, which are then local only. A partner that is
   * unknown to the upstream server is gone already.
   *
   * @returns The first failure of another kind, if any
   */
  private async removeUpstream(entries: Owned[]): Promise<unknown> {
    let failure = await this.removePartners(entries.filter((entry) => entry.partner));
    const removed: {names: string[]; contexts: string[]}[] = [];
    for (const entry of entries.filter((e) => !e.partner && e.partnerEvents)) {
      const events = entry.partnerEvents as string[];
      const scope = entry.partnerScope?.contexts ? {contexts: entry.partnerScope.contexts} : {};
      const gone = (err: unknown) => err instanceof BidiUpstreamError && err.code === 'invalid argument';
      try {
        // the server refuses to remove a module that lacks some of its events
        if (entry.partnerExcluded?.length) {
          await this.upstream.execute(
            'session.subscribe',
            {...entry.partnerScope, events: entry.partnerExcluded},
            undefined,
            entry.channel,
          );
          entry.partnerExcluded = undefined;
        }
        await this.upstream.execute('session.unsubscribe', {events, ...scope}, undefined, entry.channel);
        removed.push({names: events, contexts: scopeOf(entry)});
        entry.partnerEvents = undefined;
        continue;
      } catch (err) {
        if (!gone(err)) {
          failure ??= err;
          continue;
        }
      }
      // one absent event fails the whole request, so they go one by one
      const kept: string[] = [];
      for (const event of events) {
        try {
          await this.upstream.execute('session.unsubscribe', {events: [event], ...scope}, undefined, entry.channel);
          removed.push({names: [event], contexts: scopeOf(entry)});
        } catch (err) {
          if (!gone(err)) {
            kept.push(event);
            failure ??= err;
          }
        }
      }
      entry.partnerEvents = kept.length ? kept : undefined;
    }
    // without ids the server removes the events from all the subscriptions, so the others get them back
    for (const other of this.upstreamParts()) {
      const events = other.partnerEvents?.filter((e) =>
        removed.some(
          ({names, contexts}) =>
            names.some((name) => overlap(name, e)) && contexts.some((c) => scopeOf(other).includes(c)),
        ),
      );
      if (!events?.length || entries.includes(other)) {
        continue;
      }
      try {
        await this.restoreUpstream(other, events);
      } catch (err) {
        this.log.warn(`Could not restore the upstream events of another subscription: ${(err as Error).message}`);
      }
    }
    return failure;
  }

  // Subscribing a module brings back its events that were removed from the part, so they are removed
  // again, and given back to the other parts that have them.
  private async restoreUpstream(part: Owned, events: string[]): Promise<void> {
    await this.upstream.execute('session.subscribe', {...part.partnerScope, events}, undefined, part.channel);
    const scope = part.partnerScope?.contexts ? {contexts: part.partnerScope.contexts} : {};
    for (const event of (part.partnerExcluded ?? []).filter((e) => events.includes(e.split('.')[0]))) {
      await this.upstream.execute('session.unsubscribe', {events: [event], ...scope}, undefined, part.channel);
      for (const holder of this.upstreamParts()) {
        const has = holder.partnerEvents?.some((e) => overlap(e, event)) && !holder.partnerExcluded?.includes(event);
        if (holder !== part && has && scopeOf(holder).some((c) => scopeOf(part).includes(c))) {
          await this.upstream.execute(
            'session.subscribe',
            {...holder.partnerScope, events: [event]},
            undefined,
            holder.channel,
          );
        }
      }
    }
  }

  private async removePartners(entries: Owned[]): Promise<unknown> {
    if (!entries.length) {
      return undefined;
    }
    try {
      await this.upstream.execute('session.unsubscribe', {subscriptions: entries.map((e) => e.partner)});
      entries.forEach((entry) => (entry.partner = null));
      return undefined;
    } catch {
      // one absent partner fails the whole batch, so the rest is tried one by one
    }
    let failure: unknown;
    for (const entry of entries) {
      try {
        await this.upstream.execute('session.unsubscribe', {subscriptions: [entry.partner]});
        entry.partner = null;
      } catch (err) {
        if (err instanceof BidiUpstreamError && err.code === 'invalid argument') {
          entry.partner = null;
        } else {
          this.log.debug(`Could not remove an upstream subscription: ${(err as Error).message}`);
          failure ??= err;
        }
      }
    }
    return failure;
  }

  private async reply(cmd: Subscribe | Unsubscribe, response: BiDiResponse): Promise<void> {
    const channel = cmd.channel === undefined ? {} : {'goog:channel': cmd.channel};
    await this.send(JSON.stringify({...response, ...channel}), {binary: false});
  }

  private parse(data: Buffer): Subscribe | Unsubscribe | undefined {
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return undefined;
    }
    const isStrings = (v: unknown): v is string[] =>
      Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string');
    const params = msg?.params;
    const channel = typeof msg?.['goog:channel'] === 'string' ? msg['goog:channel'] : undefined;
    // a malformed id is left to the upstream server, which answers with the protocol error
    if (!Number.isSafeInteger(msg?.id) || msg.id < 0 || !params || typeof params !== 'object') {
      return undefined;
    }
    if (msg.method === 'session.subscribe' && isStrings(params.events)) {
      return {kind: 'subscribe', id: msg.id, channel, params};
    }
    if (
      msg.method === 'session.unsubscribe' &&
      (params.subscriptions === undefined
        ? isStrings(params.events) &&
          (params.contexts === undefined ||
            (Array.isArray(params.contexts) && params.contexts.every((c: unknown) => typeof c === 'string')))
        : isStrings(params.subscriptions) && params.events === undefined && params.contexts === undefined)
    ) {
      return {kind: 'unsubscribe', id: msg.id, channel, params};
    }
    return undefined;
  }
}

function success(id: number): SuccessBiDiCommandResponse {
  return {id, type: 'success', result: {}} as SuccessBiDiCommandResponse;
}

function invalidArgument(id: number, message: string): ErrorBiDiCommandResponse {
  return {id, type: 'error', error: 'invalid argument', message} as ErrorBiDiCommandResponse;
}

function unknownError(id: number, message: string): ErrorBiDiCommandResponse {
  return {id, type: 'error', error: 'unknown error', message} as ErrorBiDiCommandResponse;
}

// the contexts that an upstream part is subscribed in ('': all of them)
function scopeOf(entry: Owned): string[] {
  const contexts = entry.partnerScope?.contexts;
  return Array.isArray(contexts) && contexts.length ? (contexts as string[]) : [''];
}

// whether two event or module names cover a common event
function overlap(a: string, b: string): boolean {
  return a === b || a === b.split('.')[0] || b === a.split('.')[0];
}

function stringsOrUndefined(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
}

function toErrorResponse(id: number, err: unknown): ErrorBiDiCommandResponse {
  if (err instanceof BidiUpstreamError) {
    return {
      id,
      type: 'error',
      error: err.code,
      message: err.message,
      stacktrace: err.upstreamStacktrace,
    } as ErrorBiDiCommandResponse;
  }
  return {
    id,
    type: 'error',
    error: 'unknown error',
    message: err instanceof Error ? err.message : String(err),
  } as ErrorBiDiCommandResponse;
}

// the limits of the driver
const MAX_ITEMS = 1000;
const MAX_NAME_LENGTH = 256;

function checkNames({
  events,
  contexts,
  subscriptions,
}: {
  events?: string[];
  contexts?: string[];
  subscriptions?: string[];
}): string | undefined {
  const tooLong = (items: string[]) => items.some((item) => item.length > MAX_NAME_LENGTH);
  for (const [name, items] of [
    ['events', events],
    ['subscriptions', subscriptions],
  ] as const) {
    if (items && (items.length > MAX_ITEMS || tooLong(items) || items.some((item) => !item.length))) {
      return `${name} must be non-empty strings of at most ${MAX_NAME_LENGTH} characters, ${MAX_ITEMS} at most`;
    }
  }
  if (contexts && (contexts.length > MAX_ITEMS || tooLong(contexts))) {
    return `contexts must be strings of at most ${MAX_NAME_LENGTH} characters, ${MAX_ITEMS} at most`;
  }
  return undefined;
}
