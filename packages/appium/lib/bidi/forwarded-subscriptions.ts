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
  // id of the upstream partner (null: there is none)
  partner: string | null;
  channel?: string;
  // the ids of the parts of the subscription in the driver; they are made anew when the events change
  driverIds: string[];
  // the local part of the subscription: event -> contexts
  events: Map<string, string[]>;
}

// the limit of the subscriptions that the driver keeps
const MAX_SUBSCRIPTIONS = 100;
const SLOT_LIMIT = /Cannot create more than \d+ subscriptions/;

/**
 * Handles `session.subscribe`/`session.unsubscribe` of a forwarded connection for the events that
 * Appium emits itself, and leaves everything else to the upstream server.
 */
export class ForwardedSubscriptions {
  // the subscriptions of this connection by their public id; the store of the driver is shared by the session
  private readonly owned = new Map<string, Owned>();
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
      return local.length ? () => this.subscribe(command, local, remote) : null;
    }
    const {events, subscriptions} = command.params;
    if (subscriptions) {
      return subscriptions.some((id) => this.owned.has(id)) ? () => this.unsubscribeIds(command, subscriptions) : null;
    }
    const {local, remote} = split(events as string[]);
    return local.length ? () => this.unsubscribeEvents(command, local, remote) : null;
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

  /** Remove the local subscriptions that this connection has made, one by one */
  async dispose(): Promise<void> {
    this.closed = true;
    for (const entry of this.owned.values()) {
      await this.removeLocal(entry);
    }
    this.owned.clear();
  }

  private async subscribe(cmd: Subscribe, local: string[], remote: string[]): Promise<void> {
    const request = {id: cmd.id, method: 'session.subscribe', params: {...cmd.params, events: local}};
    let localRes = await this.runLocal(request);
    // the parts that a partial unsubscription has split off must not cost the client its slots
    if (localRes.type === 'error' && SLOT_LIMIT.test(localRes.message) && (await this.collapse())) {
      localRes = await this.runLocal(request);
    }
    if (localRes.type === 'error') {
      return await this.reply(cmd, localRes);
    }
    const localId = (localRes.result as {subscription: string}).subscription;
    const contexts = Array.isArray(cmd.params.contexts) ? (cmd.params.contexts as string[]) : [''];
    const owned: Owned = {
      partner: null,
      channel: cmd.channel,
      driverIds: [localId],
      events: new Map(local.map((event) => [event, [...new Set(contexts)]])),
    };
    if (this.closed) {
      // the connection has gone while the subscription was being made, and dispose() has not seen it
      return await this.removeLocal(owned);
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
      )) as {subscription: string};
      // the entry is gone if the connection closed meanwhile; the upstream partner goes with its socket
      if (this.owned.has(localId)) {
        owned.partner = res.subscription;
      }
      this.pruneEmptied();
      await replied;
    } catch (err) {
      this.owned.delete(localId);
      await this.removeLocal(owned);
      await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
  }

  private async unsubscribeIds(cmd: Unsubscribe, requested: string[]): Promise<void> {
    const ids = [...new Set(requested)];
    const local = ids.filter((id) => this.owned.has(id));
    const rest = ids.filter((id) => !this.owned.has(id));
    try {
      if (rest.length) {
        await this.upstream.execute('session.unsubscribe', {subscriptions: rest});
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    // the local part of a subscription is bookkept here, so there is nothing that could fail
    for (const id of local) {
      const entry = this.owned.get(id) as Owned;
      await this.removeLocal(entry);
      entry.events.clear();
      if (!entry.partner) {
        this.owned.delete(id);
      }
    }
    const failure = await this.removeUpstream(local.filter((id) => this.owned.get(id)?.partner));
    await this.reply(
      cmd,
      failure
        ? toErrorResponse(cmd.id, failure)
        : ({id: cmd.id, type: 'success', result: {}} as SuccessBiDiCommandResponse),
    );
  }

  private async unsubscribeEvents(cmd: Unsubscribe, local: string[], remote: string[]): Promise<void> {
    // the driver checks the request before it changes anything, and so must this
    const invalid = checkNames(cmd.params);
    if (invalid) {
      return await this.reply(cmd, {
        id: cmd.id,
        type: 'error',
        error: 'invalid argument',
        message: invalid,
      } as ErrorBiDiCommandResponse);
    }
    try {
      if (remote.length) {
        await this.upstream.execute('session.unsubscribe', {...cmd.params, events: remote}, undefined, cmd.channel);
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    // only the subscriptions of this connection and channel are touched, the store of the driver is shared
    const contexts = cmd.params.contexts ?? [''];
    let failure: string | undefined;
    for (const entry of this.owned.values()) {
      if (entry.channel !== cmd.channel) {
        continue;
      }
      let changed = false;
      for (const event of local) {
        const subscribed = entry.events.get(event);
        if (!subscribed) {
          continue;
        }
        const remaining = subscribed.filter((context) => !contexts.includes(context));
        if (remaining.length) {
          entry.events.set(event, remaining);
        } else {
          entry.events.delete(event);
        }
        changed = true;
      }
      if (changed) {
        const failed = await this.resync(entry);
        failure ??= failed;
      }
    }
    await this.reply(
      cmd,
      failure
        ? ({id: cmd.id, type: 'error', error: 'unknown error', message: failure} as ErrorBiDiCommandResponse)
        : ({id: cmd.id, type: 'success', result: {}} as SuccessBiDiCommandResponse),
    );
  }

  // Replaces the parts in the driver with ones for the remaining events: one per set of contexts, or if the
  // driver has no slots for them, a single one with all the contexts, since the events are matched here as well.
  private async resync(entry: Owned): Promise<string | undefined> {
    await this.removeLocal(entry);
    const requests = partsOf(entry);
    let failure = await this.subscribeParts(entry, requests);
    if (failure && requests.length > 1) {
      await this.removeLocal(entry);
      failure = await this.subscribeParts(entry, [mergeRequests(requests)]);
    }
    if (failure) {
      this.log.warn(`Could not keep the subscriptions of ${entry.channel ?? 'the default channel'}: ${failure}`);
    }
    if (this.closed) {
      // the connection has gone meanwhile, and dispose() has not seen the new parts
      await this.removeLocal(entry);
    }
    return failure;
  }

  // Merges the parts of a split subscription, one at a time until a slot is free; returns whether one was
  private async collapse(): Promise<boolean> {
    for (const entry of this.owned.values()) {
      if (entry.driverIds.length < 2) {
        continue;
      }
      const parts = partsOf(entry);
      await this.removeLocal(entry);
      const merged = !(await this.subscribeParts(entry, [mergeRequests(parts)]));
      if (!merged) {
        // the union may not fit the limits of the driver, the subscription stays as it was
        await this.removeLocal(entry);
        const failure = await this.subscribeParts(entry, parts);
        if (failure) {
          this.log.warn(`Could not restore the parts of a subscription: ${failure}`);
        }
      }
      if (this.closed) {
        await this.removeLocal(entry);
      }
      if (merged) {
        return true;
      }
    }
    return false;
  }

  private async subscribeParts(
    entry: Owned,
    requests: {events: string[]; contexts: string[]}[],
  ): Promise<string | undefined> {
    for (const params of requests) {
      const res = await this.runLocal({id: 0, method: 'session.subscribe', params});
      if (res.type === 'error') {
        return res.message;
      }
      entry.driverIds.push((res.result as {subscription: string}).subscription);
    }
    return undefined;
  }

  // the driver evicts its emptied subscriptions when it needs the slot, so does this
  private pruneEmptied(): void {
    if (this.owned.size <= MAX_SUBSCRIPTIONS) {
      return;
    }
    for (const [id, entry] of this.owned) {
      if (!entry.events.size && !entry.partner) {
        this.owned.delete(id);
        return;
      }
    }
  }

  private async removeLocal(entry: Owned): Promise<void> {
    for (const id of entry.driverIds.splice(0)) {
      const res = await this.runLocal({id: 0, method: 'session.unsubscribe', params: {subscriptions: [id]}});
      if (res.type === 'error') {
        this.log.debug(`Could not remove subscription ${id}: ${res.message}`);
      }
    }
  }

  /**
   * Remove the upstream partners of the merged subscriptions. A mapping goes only with its partner,
   * so that the client can retry with the same id after a failure.
   *
   * @returns The first failure that is not an unknown partner, if any
   */
  private async removeUpstream(ids: string[]): Promise<unknown> {
    if (!ids.length) {
      return undefined;
    }
    const partner = (id: string) => this.owned.get(id)?.partner as string;
    try {
      await this.upstream.execute('session.unsubscribe', {subscriptions: ids.map(partner)});
      ids.forEach((id) => this.owned.delete(id));
      return undefined;
    } catch {
      // one absent partner fails the whole batch, so the rest is tried one by one
    }
    let failure: unknown;
    for (const id of ids) {
      try {
        await this.upstream.execute('session.unsubscribe', {subscriptions: [partner(id)]});
        this.owned.delete(id);
      } catch (err) {
        if (err instanceof BidiUpstreamError && err.code === 'invalid argument') {
          // the partner is gone already
          this.owned.delete(id);
        } else {
          this.log.debug(`Could not remove the upstream subscription of ${id}: ${(err as Error).message}`);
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
    if (typeof msg?.id !== 'number' || !params || typeof params !== 'object') {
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

function checkNames({events, contexts}: {events?: string[]; contexts?: string[]}): string | undefined {
  const tooLong = (items: string[]) => items.some((item) => item.length > MAX_NAME_LENGTH);
  if (events && (events.length > MAX_ITEMS || tooLong(events) || events.some((e) => !e.length))) {
    return `events must be non-empty strings of at most ${MAX_NAME_LENGTH} characters, ${MAX_ITEMS} at most`;
  }
  if (contexts && (contexts.length > MAX_ITEMS || tooLong(contexts))) {
    return `contexts must be strings of at most ${MAX_NAME_LENGTH} characters, ${MAX_ITEMS} at most`;
  }
  return undefined;
}

function mergeRequests(requests: {events: string[]; contexts: string[]}[]): {events: string[]; contexts: string[]} {
  return {
    events: requests.flatMap((r) => r.events),
    contexts: [...new Set(requests.flatMap((r) => r.contexts))],
  };
}

// the parts of the subscription in the driver: one per set of contexts
function partsOf(entry: Owned): {events: string[]; contexts: string[]}[] {
  const groups = new Map<string, string[]>();
  for (const [event, contexts] of entry.events) {
    const key = JSON.stringify(contexts);
    groups.set(key, [...(groups.get(key) ?? []), event]);
  }
  return [...groups].map(([key, events]) => ({events, contexts: JSON.parse(key) as string[]}));
}
