import {MAX_BIDI_NAME_LENGTH, MAX_BIDI_SUBSCRIPTION_ENTRIES} from '@appium/base-driver';
import type {ErrorBiDiCommandResponse, StringRecord, SuccessBiDiCommandResponse} from '@appium/types';

import {BidiUpstreamError} from './upstream.js';

export type BiDiResponse = SuccessBiDiCommandResponse | ErrorBiDiCommandResponse;
export type RunLocal = (command: {id: number; method: string; params: StringRecord}) => Promise<BiDiResponse>;
export interface Subscribe {
  kind: 'subscribe';
  id: number;
  channel?: string;
  params: StringRecord & {events: string[]};
}
export interface Unsubscribe {
  kind: 'unsubscribe';
  id: number;
  channel?: string;
  params: StringRecord & {events?: string[]; subscriptions?: string[]; contexts?: string[]};
}
export interface Owned {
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

export function success(id: number): SuccessBiDiCommandResponse {
  return {id, type: 'success', result: {}} as SuccessBiDiCommandResponse;
}

export function invalidArgument(id: number, message: string): ErrorBiDiCommandResponse {
  return {id, type: 'error', error: 'invalid argument', message} as ErrorBiDiCommandResponse;
}

export function unknownError(id: number, message: string): ErrorBiDiCommandResponse {
  return {id, type: 'error', error: 'unknown error', message} as ErrorBiDiCommandResponse;
}

export interface TreeNode {
  context: string;
  children?: TreeNode[];
}

export function treeContexts(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) => [node.context, ...treeContexts(node.children ?? [])]);
}

// the limit of the records of the subscriptions that were forwarded untouched
export const MAX_RAW = 1000;

// the contexts that an event of an upstream part is subscribed in
export function contextsOf(entry: Owned, event: string, overrides = entry.partnerContexts): string[] {
  const module = event.includes('.') ? event.split('.')[0] : undefined;
  return overrides?.get(event) ?? (module ? overrides?.get(module) : undefined) ?? scopeOf(entry);
}

// the contexts of a command that is forwarded untouched ('': all of them)
export function rawContexts(command: Subscribe): string[] {
  const contexts = stringsOrUndefined(command.params.contexts);
  return contexts?.length ? [...new Set(contexts)] : [''];
}

// A browsing context that is gone fails a request with `no such frame`; the others are then done one by one.
export async function inLiveContexts(contexts: string[], run: (contexts: string[]) => Promise<unknown>): Promise<void> {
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

export function contextsParam(contexts: string[]): {contexts?: string[]} {
  return contexts.includes('') ? {} : {contexts};
}

export function subscribeParams(entry: Owned, events: string[], contexts: string[]): StringRecord {
  const {contexts: _all, ...rest} = entry.partnerScope ?? {};
  return {...rest, events, ...contextsParam(contexts)};
}

// the contexts that an upstream part is subscribed in ('': all of them)
export function scopeOf(entry: Owned): string[] {
  const contexts = entry.partnerScope?.contexts;
  return Array.isArray(contexts) && contexts.length ? (contexts as string[]) : [''];
}

// whether two event or module names cover a common event
export function overlap(a: string, b: string): boolean {
  return a === b || a === b.split('.')[0] || b === a.split('.')[0];
}

export function stringsOrUndefined(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
}

export function toErrorResponse(id: number, err: unknown): ErrorBiDiCommandResponse {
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

export function checkNames({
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
