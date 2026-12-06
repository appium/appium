import {MAX_BIDI_NAME_LENGTH, MAX_BIDI_SUBSCRIPTION_ENTRIES, MAX_BIDI_SUBSCRIPTIONS} from '@appium/base-driver';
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
  // the contexts that an event of the part is left in, if fewer than the part has (empty: the event of a module is gone)
  partnerContexts?: Map<string, string[]>;
  channel?: string;
  // the user contexts that the subscription is scoped to
  userContexts?: string[];
  // ids of the subscriptions in the driver, one per set of contexts (empty: removed)
  driverIds: string[];
  // what the connection is subscribed to: event -> contexts
  events: Map<string, string[]>;
}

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
  private readonly raw = new Map<string, Owned>();
  // the records that subscriptions in flight are going to add, with the number of the subscriptions
  private readonly reserved = new Map<string, number>();
  // whether the upstream server returns subscription ids (unknown until it answers a subscription)
  private serverIds: boolean | undefined;
  // browser ids that a failed batch has removed upstream already, by batch, so that it can be sent again
  private readonly removedUpstream = new Map<string, Set<string>>();
  // by-name unsubscriptions that have been done upstream while the local part failed: request -> events
  private readonly removedByName = new Map<string, Set<string>>();
  // the events that have been subscribed again while a by-name unsubscription was running
  private readonly resubscribed: string[][] = [];
  // events that the removal of another subscription took from a part, and that are not subscribed again yet
  private readonly pendingRestore = new WeakMap<Owned, string[]>();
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
        // the records are only needed for a server that gives no ids
        return this.serverIds ? null : () => this.forwardSubscribe(command, data);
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

  /** @returns The frame with the channel set on it, as the upstream server expects it */
  tag<T extends object>(frame: T, channel: string | undefined): T {
    return this.upstream.tag(frame, channel);
  }

  /** Whether this connection has any subscription to the event, in whatever context */
  hasSubscription(method: string): boolean {
    const names = [method, method.split('.')[0]];
    return [...this.owned.values()].some(({events}) => names.some((n) => events.get(n)?.length));
  }

  /**
   * @returns What to do with the result of a command that is forwarded as it is, if it matters here
   */
  observe(data: Buffer): (() => void) | undefined {
    const command = this.parse(data);
    if (command?.kind === 'subscribe') {
      // the events are back upstream only when the server has accepted the request
      return () => this.restored(command.params.events);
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
    this.raw.clear();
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
        // servers that predate the subscription id of the spec do not return it
        this.serverIds = typeof res?.subscription === 'string';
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

  // The upstream parts that have no id lose the events that were removed by name, in the contexts of the
  // removal only; it does not reach the subscriptions of other contexts.
  private dropPartnerEvents(names: string[], channel: string | undefined, contexts?: string[]): void {
    const removal = contexts?.length ? contexts : [''];
    for (const entry of this.upstreamParts()) {
      if (entry.channel !== channel || !entry.partnerEvents) {
        continue;
      }
      const events = entry.partnerEvents;
      const overrides = new Map(entry.partnerContexts);
      const cut = (target: string) => {
        const current = contextsOf(entry, target, overrides);
        const left = current.filter((context) => !removal.includes(context));
        if (left.length < current.length) {
          overrides.set(target, left);
        }
      };
      for (const name of names) {
        for (const e of events) {
          if (name === e || name === e.split('.')[0]) {
            cut(e);
          } else if (name.includes('.') && name.split('.')[0] === e) {
            cut(name);
          }
        }
        [...overrides.keys()].filter((key) => key.split('.')[0] === name).forEach(cut);
      }
      const left = events.filter((e) => overrides.get(e)?.length !== 0);
      for (const key of overrides.keys()) {
        if (!left.some((e) => e === key || e === key.split('.')[0])) {
          overrides.delete(key);
        }
      }
      entry.partnerEvents = left.length ? left : undefined;
      entry.partnerContexts = left.length && overrides.size ? overrides : undefined;
    }
    for (const [key, entry] of this.raw) {
      if (!entry.partnerEvents) {
        this.raw.delete(key);
      }
    }
  }

  // Forwards a subscription as it is. If the server gives no id, it is remembered, so that the removal of
  // another subscription can give it its events back; the records of a connection are limited.
  private async forwardSubscribe(command: Subscribe, data: Buffer): Promise<void> {
    const keys = this.rawKeys(command);
    if (this.exceeds(keys)) {
      await this.reclaimRaw();
      if (this.exceeds(keys)) {
        return await this.reply(command, invalidArgument(command.id, 'Too many subscriptions'));
      }
    }
    // the keys are held until the response, also the saved ones, which an unsubscription may remove meanwhile
    keys.forEach((key) => this.reserved.set(key, (this.reserved.get(key) ?? 0) + 1));
    try {
      await this.upstream.forward(data, (result) => {
        this.restored(command.params.events);
        if (typeof (result as {subscription?: unknown} | undefined)?.subscription === 'string') {
          this.serverIds = true;
        } else {
          this.serverIds = false;
          this.record(command, keys);
        }
      });
    } finally {
      for (const key of keys) {
        const left = (this.reserved.get(key) ?? 1) - 1;
        if (left) {
          this.reserved.set(key, left);
        } else {
          this.reserved.delete(key);
        }
      }
    }
  }

  private exceeds(keys: string[]): boolean {
    return new Set([...this.raw.keys(), ...this.reserved.keys(), ...keys]).size > MAX_RAW;
  }

  // the records of the browsing contexts that are gone make room for new ones
  private async reclaimRaw(): Promise<void> {
    let live: Set<string>;
    try {
      const {contexts} = (await this.upstream.execute('browsingContext.getTree', {})) as {contexts: TreeNode[]};
      live = new Set(treeContexts(contexts));
    } catch {
      return;
    }
    for (const [key, entry] of this.raw) {
      const [context] = scopeOf(entry);
      if (context && !live.has(context)) {
        this.raw.delete(key);
      }
    }
  }

  // one record per channel, user contexts and context, so that repeated subscriptions do not pile up
  private record(command: Subscribe, keys: string[]): void {
    const {events} = command.params;
    const userContexts = stringsOrUndefined(command.params.userContexts);
    const contexts = rawContexts(command);
    keys.forEach((key, i) => {
      const known = this.raw.get(key);
      if (known?.partnerEvents) {
        known.partnerEvents = [...new Set([...known.partnerEvents, ...events])];
        // subscribing again brings back what was removed from the events and their modules
        for (const name of known.partnerContexts?.keys() ?? []) {
          if (events.some((e) => name === e || name.split('.')[0] === e)) {
            known.partnerContexts?.delete(name);
          }
        }
        return;
      }
      this.raw.set(key, {
        partner: null,
        partnerEvents: [...new Set(events)],
        partnerScope: {...(userContexts ? {userContexts} : {}), ...contextsParam([contexts[i]])},
        channel: command.channel,
        driverIds: [],
        events: new Map(),
      });
    });
  }

  private rawKeys(command: Subscribe): string[] {
    const userContexts = stringsOrUndefined(command.params.userContexts);
    // the order and repeats of user contexts do not matter for the key
    const normalized = userContexts ? [...new Set(userContexts)].sort() : null;
    return rawContexts(command).map((context) => JSON.stringify([command.channel, normalized, context]));
  }

  private upstreamParts(): Owned[] {
    return [...this.owned.values(), ...this.raw.values()];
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
    if (this.owned.size <= MAX_BIDI_SUBSCRIPTIONS) {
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
      failure ??= await this.removePartnerEvents(entry, removed);
    }
    // without ids the server removes the events from all the subscriptions, so the others get them back
    // a restore that failed is tried again by the next removal, such as the retry of the same request
    for (const other of this.upstreamParts()) {
      if (entries.includes(other)) {
        continue;
      }
      const pending = this.pendingRestore.get(other) ?? [];
      const events = other.partnerEvents?.filter(
        (e) =>
          pending.includes(e) ||
          removed.some(
            ({names, contexts}) =>
              names.some((name) => overlap(name, e)) && contexts.some((c) => contextsOf(other, e).includes(c)),
          ),
      );
      if (!events?.length) {
        this.pendingRestore.delete(other);
        continue;
      }
      try {
        await this.restoreUpstream(other, events);
        this.pendingRestore.delete(other);
      } catch (err) {
        this.pendingRestore.set(other, events);
        failure ??= err;
      }
    }
    return failure;
  }

  // Removes the events by name, in the contexts that each of them is left in.
  private async removePartnerEvents(entry: Owned, removed: {names: string[]; contexts: string[]}[]): Promise<unknown> {
    const gone = (err: unknown) => err instanceof BidiUpstreamError && err.code === 'invalid argument';
    try {
      await this.completeModules(entry);
    } catch (err) {
      return err;
    }
    const groups = new Map<string, {events: string[]; contexts: string[]}>();
    for (const event of entry.partnerEvents as string[]) {
      const contexts = contextsOf(entry, event);
      const key = JSON.stringify(contexts);
      const group = groups.get(key) ?? {events: [], contexts};
      group.events.push(event);
      groups.set(key, group);
    }
    const kept: string[] = [];
    let failure: unknown;
    for (const {events, contexts} of groups.values()) {
      const remove = (list: string[]) =>
        inLiveContexts(contexts, (live) =>
          this.upstream.execute(
            'session.unsubscribe',
            {events: list, ...contextsParam(live)},
            undefined,
            entry.channel,
          ),
        );
      try {
        await remove(events);
        removed.push({names: events, contexts});
        continue;
      } catch (err) {
        if (!gone(err)) {
          kept.push(...events);
          failure ??= err;
          continue;
        }
      }
      // one absent event fails the whole request, so they go one by one
      for (const event of events) {
        try {
          await remove([event]);
          removed.push({names: [event], contexts});
        } catch (err) {
          if (!gone(err)) {
            kept.push(event);
            failure ??= err;
          }
        }
      }
    }
    entry.partnerEvents = kept.length ? kept : undefined;
    entry.partnerContexts = kept.length ? entry.partnerContexts : undefined;
    return failure;
  }

  // The server refuses to remove a module that lacks some of its events, so they are subscribed again.
  private async completeModules(entry: Owned): Promise<void> {
    for (const [member, contexts] of entry.partnerContexts ?? []) {
      const module = member.split('.')[0];
      if (module === member || !entry.partnerEvents?.includes(module)) {
        continue;
      }
      const missing = contextsOf(entry, module).filter((c) => !contexts.includes(c));
      if (missing.length) {
        await inLiveContexts(missing, (live) =>
          this.upstream.execute('session.subscribe', subscribeParams(entry, [member], live), undefined, entry.channel),
        );
      }
      entry.partnerContexts?.delete(member);
    }
  }

  // Subscribing a module brings back its events that were removed from the part, so they are removed
  // again, and given back to the other parts that have them.
  private async restoreUpstream(part: Owned, events: string[]): Promise<void> {
    const groups = new Map<string, {events: string[]; contexts: string[]}>();
    for (const event of events) {
      const contexts = contextsOf(part, event);
      const group = groups.get(JSON.stringify(contexts)) ?? {events: [], contexts};
      group.events.push(event);
      groups.set(JSON.stringify(contexts), group);
    }
    for (const group of groups.values()) {
      await inLiveContexts(group.contexts, (live) =>
        this.upstream.execute('session.subscribe', subscribeParams(part, group.events, live), undefined, part.channel),
      );
    }
    for (const [member, contexts] of part.partnerContexts ?? []) {
      const module = member.split('.')[0];
      const back = events.includes(module) ? contextsOf(part, module).filter((c) => !contexts.includes(c)) : [];
      if (module === member || !back.length) {
        continue;
      }
      await inLiveContexts(back, (live) =>
        this.upstream.execute(
          'session.unsubscribe',
          {events: [member], ...contextsParam(live)},
          undefined,
          part.channel,
        ),
      );
      for (const holder of this.upstreamParts()) {
        const given = back.filter((c) => contextsOf(holder, member).includes(c));
        if (holder !== part && holder.partnerEvents?.some((e) => overlap(e, member)) && given.length) {
          await inLiveContexts(given, (live) =>
            this.upstream.execute(
              'session.subscribe',
              subscribeParams(holder, [member], live),
              undefined,
              holder.channel,
            ),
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
    await this.send(JSON.stringify(this.upstream.tag(response, cmd.channel)), {binary: false});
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
    const channel = this.upstream.channelOf(msg);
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

interface TreeNode {
  context: string;
  children?: TreeNode[];
}

function treeContexts(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) => [node.context, ...treeContexts(node.children ?? [])]);
}

// the limit of the records of the subscriptions that were forwarded untouched
const MAX_RAW = 1000;

// the contexts that an event of an upstream part is subscribed in
function contextsOf(entry: Owned, event: string, overrides = entry.partnerContexts): string[] {
  const module = event.includes('.') ? event.split('.')[0] : undefined;
  return overrides?.get(event) ?? (module ? overrides?.get(module) : undefined) ?? scopeOf(entry);
}

// the contexts of a command that is forwarded untouched ('': all of them)
function rawContexts(command: Subscribe): string[] {
  const contexts = stringsOrUndefined(command.params.contexts);
  return contexts?.length ? [...new Set(contexts)] : [''];
}

// A browsing context that is gone fails a request with `no such frame`; the others are then done one by one.
async function inLiveContexts(contexts: string[], run: (contexts: string[]) => Promise<unknown>): Promise<void> {
  const gone = (err: unknown) => err instanceof BidiUpstreamError && err.code === 'no such frame';
  try {
    await run(contexts);
  } catch (err) {
    if (!gone(err)) {
      throw err;
    }
    for (const context of contexts) {
      try {
        await run([context]);
      } catch (inner) {
        if (!gone(inner)) {
          throw inner;
        }
      }
    }
  }
}

function contextsParam(contexts: string[]): {contexts?: string[]} {
  return contexts.includes('') ? {} : {contexts};
}

function subscribeParams(entry: Owned, events: string[], contexts: string[]): StringRecord {
  const {contexts: _all, ...rest} = entry.partnerScope ?? {};
  return {...rest, events, ...contextsParam(contexts)};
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

function checkNames({
  events,
  contexts,
  subscriptions,
}: {
  events?: string[];
  contexts?: string[];
  subscriptions?: string[];
}): string | undefined {
  const tooLong = (items: string[]) => items.some((item) => item.length > MAX_BIDI_NAME_LENGTH);
  for (const [name, items] of [
    ['events', events],
    ['subscriptions', subscriptions],
  ] as const) {
    if (
      items &&
      (items.length > MAX_BIDI_SUBSCRIPTION_ENTRIES || tooLong(items) || items.some((item) => !item.length))
    ) {
      return `${name} must be non-empty strings of at most ${MAX_BIDI_NAME_LENGTH} characters, ${MAX_BIDI_SUBSCRIPTION_ENTRIES} at most`;
    }
  }
  if (contexts && (contexts.length > MAX_BIDI_SUBSCRIPTION_ENTRIES || tooLong(contexts))) {
    return `contexts must be strings of at most ${MAX_BIDI_NAME_LENGTH} characters, ${MAX_BIDI_SUBSCRIPTION_ENTRIES} at most`;
  }
  return undefined;
}
