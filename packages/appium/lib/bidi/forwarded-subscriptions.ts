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
  // the local part of the subscription: event -> contexts, as the driver keeps it
  events: Map<string, string[]>;
}

/**
 * Handles `session.subscribe`/`session.unsubscribe` of a forwarded connection for the events that
 * Appium emits itself, and leaves everything else to the upstream server.
 */
export class ForwardedSubscriptions {
  // the subscriptions of this connection by their local id; the driver's own store is shared by the session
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
    for (const id of this.owned.keys()) {
      this.owned.delete(id);
      await this.removeLocal(id);
    }
  }

  private async subscribe(cmd: Subscribe, local: string[], remote: string[]): Promise<void> {
    const localRes = await this.runLocal({
      id: cmd.id,
      method: 'session.subscribe',
      params: {...cmd.params, events: local},
    });
    if (localRes.type === 'error') {
      return await this.reply(cmd, localRes);
    }
    const localId = (localRes.result as {subscription: string}).subscription;
    if (this.closed) {
      // the connection has gone while the subscription was being made, and dispose() has not seen it
      return await this.removeLocal(localId);
    }
    const contexts = Array.isArray(cmd.params.contexts) ? (cmd.params.contexts as string[]) : [''];
    const owned: Owned = {
      partner: null,
      channel: cmd.channel,
      events: new Map(local.map((event) => [event, [...new Set(contexts)]])),
    };
    this.owned.set(localId, owned);
    if (!remote.length) {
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
      await replied;
    } catch (err) {
      this.owned.delete(localId);
      await this.removeLocal(localId);
      await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
  }

  private async unsubscribeIds(cmd: Unsubscribe, ids: string[]): Promise<void> {
    const local = ids.filter((id) => this.owned.has(id));
    const rest = ids.filter((id) => !this.owned.has(id));
    try {
      if (rest.length) {
        await this.upstream.execute('session.unsubscribe', {subscriptions: rest});
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    // an id without an upstream partner must be known to the driver, or nothing is removed
    const localOnly = local.filter((id) => !this.owned.get(id)?.partner);
    if (localOnly.length) {
      const strict = await this.runLocal({
        id: cmd.id,
        method: 'session.unsubscribe',
        params: {subscriptions: localOnly},
      });
      if (strict.type === 'error') {
        return await this.reply(cmd, strict);
      }
      localOnly.forEach((id) => this.owned.delete(id));
    }
    // the local part of a merged subscription may have expired in the driver, its partner must still go
    const merged = local.filter((id) => this.owned.get(id)?.partner);
    for (const id of merged) {
      await this.removeLocal(id);
      this.owned.get(id)?.events.clear();
    }
    const failure = await this.removeUpstream(merged);
    await this.reply(
      cmd,
      failure
        ? toErrorResponse(cmd.id, failure)
        : ({id: cmd.id, type: 'success', result: {}} as SuccessBiDiCommandResponse),
    );
  }

  private async unsubscribeEvents(cmd: Unsubscribe, local: string[], remote: string[]): Promise<void> {
    try {
      if (remote.length) {
        await this.upstream.execute('session.unsubscribe', {...cmd.params, events: remote});
      }
    } catch (err) {
      return await this.reply(cmd, toErrorResponse(cmd.id, err));
    }
    const res = await this.runLocal({
      id: cmd.id,
      method: 'session.unsubscribe',
      params: {...cmd.params, events: local},
    });
    if (res.type === 'success') {
      this.forgetEvents(local, cmd.params.contexts ?? ['']);
    }
    await this.reply(cmd, res);
  }

  // mirrors what the driver does to its own subscriptions
  private forgetEvents(events: string[], contexts: string[]): void {
    for (const {events: subscribed} of this.owned.values()) {
      for (const event of events) {
        const remaining = subscribed.get(event)?.filter((context) => !contexts.includes(context));
        if (remaining?.length) {
          subscribed.set(event, remaining);
        } else {
          subscribed.delete(event);
        }
      }
    }
  }

  private async removeLocal(id: string): Promise<void> {
    const res = await this.runLocal({id: 0, method: 'session.unsubscribe', params: {subscriptions: [id]}});
    if (res.type === 'error') {
      this.log.debug(`Could not remove subscription ${id}: ${res.message}`);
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
        ? isStrings(params.events)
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
