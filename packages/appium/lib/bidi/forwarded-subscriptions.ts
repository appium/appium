import type {AppiumLogger, ErrorBiDiCommandResponse, StringRecord, SuccessBiDiCommandResponse} from '@appium/types';

import {classifyBidiEvent, declaredEvents, type EventRoute} from './event-routing.js';
import {type BidiUpstreamChannel, BidiUpstreamError} from './upstream.js';

type SendData = (data: string | Buffer, options?: {binary?: boolean}) => Promise<void>;
type BiDiResponse = SuccessBiDiCommandResponse | ErrorBiDiCommandResponse;
type RunLocal = (command: {id: number; method: string; params: StringRecord}) => Promise<BiDiResponse>;
interface Subscribe {
  kind: 'subscribe';
  id: number;
  params: StringRecord & {events: string[]};
}
interface Unsubscribe {
  kind: 'unsubscribe';
  id: number;
  params: StringRecord & {events?: string[]; subscriptions?: string[]};
}

/**
 * Handles `session.subscribe`/`session.unsubscribe` of a forwarded connection for the events that
 * Appium emits itself, and leaves everything else to the upstream server.
 */
export class ForwardedSubscriptions {
  // local subscription id -> id of its upstream partner (null: there is none)
  private readonly owned = new Map<string, string | null>();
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
      return await this.reply(localRes);
    }
    const localId = (localRes.result as {subscription: string}).subscription;
    if (this.closed) {
      // the connection has gone while the subscription was being made, and dispose() has not seen it
      return await this.removeLocal(localId);
    }
    this.owned.set(localId, null);
    if (!remote.length) {
      return await this.reply(localRes);
    }
    let replied: Promise<void> | undefined;
    try {
      const res = (await this.upstream.execute('session.subscribe', {...cmd.params, events: remote}, () => {
        // written before the next upstream frame, which may already be an event of this subscription
        replied = this.reply(localRes);
      })) as {subscription: string};
      // the entry is gone if the connection closed meanwhile; the upstream partner goes with its socket
      if (this.owned.has(localId)) {
        this.owned.set(localId, res.subscription);
      }
      await replied;
    } catch (err) {
      this.owned.delete(localId);
      await this.removeLocal(localId);
      await this.reply(toErrorResponse(cmd.id, err));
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
      return await this.reply(toErrorResponse(cmd.id, err));
    }
    const localRes = await this.runLocal({id: cmd.id, method: 'session.unsubscribe', params: {subscriptions: local}});
    if (localRes.type === 'success') {
      const partners = local.map((id) => this.owned.get(id)).filter((id): id is string => Boolean(id));
      local.forEach((id) => this.owned.delete(id));
      await this.removeUpstream(partners);
      return await this.reply(localRes);
    }
    await this.unsubscribeStale(cmd.id, local);
  }

  // The local part may have expired (the driver releases the emptied subscriptions at its limit), while
  // its upstream partner is still active. Such a partner must not stay behind.
  private async unsubscribeStale(id: number, local: string[]): Promise<void> {
    let error: BiDiResponse | undefined;
    const partners: string[] = [];
    for (const localId of local) {
      const res = await this.runLocal({id, method: 'session.unsubscribe', params: {subscriptions: [localId]}});
      const partner = this.owned.get(localId);
      this.owned.delete(localId);
      if (partner) {
        partners.push(partner);
      }
      if (res.type === 'error' && !partner) {
        error ??= res;
      }
    }
    await this.removeUpstream(partners);
    await this.reply(error ?? ({id, type: 'success', result: {}} as SuccessBiDiCommandResponse));
  }

  private async unsubscribeEvents(cmd: Unsubscribe, local: string[], remote: string[]): Promise<void> {
    try {
      if (remote.length) {
        await this.upstream.execute('session.unsubscribe', {...cmd.params, events: remote});
      }
    } catch (err) {
      return await this.reply(toErrorResponse(cmd.id, err));
    }
    await this.reply(
      await this.runLocal({id: cmd.id, method: 'session.unsubscribe', params: {...cmd.params, events: local}}),
    );
  }

  private async removeLocal(id: string): Promise<void> {
    const res = await this.runLocal({id: 0, method: 'session.unsubscribe', params: {subscriptions: [id]}});
    if (res.type === 'error') {
      this.log.debug(`Could not remove subscription ${id}: ${res.message}`);
    }
  }

  // the partners may be gone already, so a failure is not the business of the client
  private async removeUpstream(ids: string[]): Promise<void> {
    if (!ids.length) {
      return;
    }
    try {
      await this.upstream.execute('session.unsubscribe', {subscriptions: ids});
    } catch {
      for (const id of ids) {
        try {
          await this.upstream.execute('session.unsubscribe', {subscriptions: [id]});
        } catch (e) {
          this.log.debug((e as Error).message);
        }
      }
    }
  }

  private async reply(response: BiDiResponse): Promise<void> {
    await this.send(JSON.stringify(response), {binary: false});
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
    if (typeof msg?.id !== 'number' || !params || typeof params !== 'object') {
      return undefined;
    }
    if (msg.method === 'session.subscribe' && isStrings(params.events)) {
      return {kind: 'subscribe', id: msg.id, params};
    }
    if (
      msg.method === 'session.unsubscribe' &&
      (params.subscriptions === undefined
        ? isStrings(params.events)
        : isStrings(params.subscriptions) && params.events === undefined && params.contexts === undefined)
    ) {
      return {kind: 'unsubscribe', id: msg.id, params};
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
