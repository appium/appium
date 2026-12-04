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
  channel?: string;
  // true if the subscription has no upstream part at all
  localOnly: boolean;
  // id of the subscription in the driver (null: it has been removed)
  driverId: string | null;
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
  // browser ids that a failed command has removed upstream already, so that it can be sent again
  private readonly removedUpstream = new Set<string>();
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
      return local.length ? this.serialized(() => this.subscribe(command, local, remote)) : null;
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

  /** Remove the local subscriptions that this connection has made, one by one */
  async dispose(): Promise<void> {
    this.closed = true;
    for (const entry of [...this.owned.values(), ...this.orphans]) {
      await this.removeLocal(entry);
    }
    this.owned.clear();
    this.orphans.length = 0;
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
      localOnly: !remote.length,
      driverId: localId,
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
      )) as {subscription: string};
      // the entry is gone if the connection closed meanwhile; the upstream partner goes with its socket
      if (this.owned.has(localId)) {
        owned.partner = res.subscription;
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
    const partnered = local.map((id) => this.owned.get(id) as Owned).filter((entry) => entry.partner);
    const sent = rest.filter((id) => !this.removedUpstream.has(id));
    const upstreamFailure = await this.removeUpstream(partnered, sent);
    if (upstreamFailure) {
      return await this.reply(cmd, toErrorResponse(cmd.id, upstreamFailure));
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
    if (failure) {
      sent.forEach((id) => this.removedUpstream.add(id));
    } else {
      local.forEach((id) => this.owned.delete(id));
      rest.forEach((id) => this.removedUpstream.delete(id));
    }
    await this.reply(cmd, failure ? unknownError(cmd.id, failure) : success(cmd.id));
  }

  private async unsubscribeEvents(cmd: Unsubscribe, local: string[], remote: string[]): Promise<void> {
    // the driver checks the request before it changes anything, and so must this
    const invalid = checkNames(cmd.params);
    if (invalid) {
      return await this.reply(cmd, invalidArgument(cmd.id, invalid));
    }
    try {
      if (remote.length) {
        await this.upstream.execute('session.unsubscribe', {...cmd.params, events: remote}, undefined, cmd.channel);
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    // Only the subscriptions of this connection and channel are touched, the store of the driver is shared.
    // A subscription that is not emptied is renewed in the driver, to release the quota of what is removed.
    const contexts = cmd.params.contexts ?? [''];
    let failure: string | undefined;
    for (const entry of this.owned.values()) {
      if (entry.channel !== cmd.channel) {
        continue;
      }
      let changed = false;
      for (const event of local) {
        const before = entry.events.get(event);
        if (!before) {
          continue;
        }
        const remaining = before.filter((context) => !contexts.includes(context));
        changed ||= remaining.length < before.length;
        if (remaining.length) {
          entry.events.set(event, remaining);
        } else {
          entry.events.delete(event);
        }
      }
      if (changed) {
        const failed = await (entry.events.size ? this.renewLocal(entry) : this.removeLocal(entry));
        failure ??= failed;
      }
    }
    await this.reply(cmd, failure ? unknownError(cmd.id, failure) : success(cmd.id));
  }

  // the driver evicts its emptied subscriptions when it needs the slot, so does this
  private pruneEmptied(): void {
    if (this.owned.size <= MAX_SUBSCRIPTIONS) {
      return;
    }
    for (const [id, entry] of this.owned) {
      if (entry.localOnly && !entry.events.size && !entry.driverId) {
        this.owned.delete(id);
        return;
      }
    }
  }

  /**
   * @returns The failure of the driver, if it could not remove the subscription; the id is then kept,
   * so that it can be tried again
   */
  private async removeLocal(entry: Owned): Promise<string | undefined> {
    const id = entry.driverId;
    if (!id) {
      return undefined;
    }
    const res = await this.runLocal({id: 0, method: 'session.unsubscribe', params: {subscriptions: [id]}});
    // the id is unknown to the driver if it is gone already
    if (res.type === 'error' && res.error !== 'invalid argument') {
      this.log.debug(`Could not remove subscription ${id}: ${res.message}`);
      return res.message;
    }
    entry.driverId = null;
    return undefined;
  }

  /**
   * Replace the subscription in the driver by one for what the connection still has, which is
   * matched against its records on delivery anyway. The contexts are the union over the events.
   *
   * @returns The failure of the driver, if any
   */
  private async renewLocal(entry: Owned): Promise<string | undefined> {
    const failed = await this.removeLocal(entry);
    if (failed) {
      return failed;
    }
    const lists = [...entry.events.values()];
    const contexts = lists.some((list) => list.includes('')) ? [] : [...new Set(lists.flat())];
    const res = await this.runLocal({
      id: 0,
      method: 'session.subscribe',
      params: {events: [...entry.events.keys()], ...(contexts.length ? {contexts} : {})},
    });
    if (res.type === 'error') {
      this.log.debug(`Could not renew a subscription: ${res.message}`);
      return res.message;
    }
    entry.driverId = (res.result as {subscription: string}).subscription;
    return undefined;
  }

  /**
   * Remove the upstream partners of the entries, which are then local only, and the browser ids, in
   * one request. A partner that is unknown to the upstream server is gone already.
   *
   * @returns The failure, if any; nothing is removed for an unknown browser id
   */
  private async removeUpstream(entries: Owned[], browserIds: string[]): Promise<unknown> {
    const ids = [...entries.map((e) => e.partner as string), ...browserIds];
    if (!ids.length) {
      return undefined;
    }
    try {
      await this.upstream.execute('session.unsubscribe', {subscriptions: ids});
      entries.forEach((entry) => (entry.partner = null));
      return undefined;
    } catch (err) {
      // an unknown id fails the whole request; if the caller supplied some, it is probably theirs
      if (browserIds.length || !(err instanceof BidiUpstreamError && err.code === 'invalid argument')) {
        return err;
      }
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
