import {EventEmitter} from 'node:events';
import nodePath from 'node:path';

import {node, util} from '@appium/support';
import type {Request, Response} from 'express';

const BASE_DRIVER_MODULE_NAME = '@appium/base-driver';

/**
 * Resolves the absolute root of the `@appium/base-driver` package. Memoized because it walks up
 * the directory tree checking `package.json` files on every call, and the result is always the
 * same for the lifetime of a test run.
 */
export const getModuleRootPath = util.memoize((moduleName: string, filePath: string): string => {
  const root = node.getModuleRootSync(moduleName, filePath);
  if (!root) {
    throw new Error(`Could not resolve the root of the '${moduleName}' module from '${filePath}'`);
  }
  return root;
});

/**
 * Snapshot tests run against the compiled `build/test/**\/*.js`; resolve to the checked-in
 * `.snapshot` file next to the TS source instead, so it's reviewable alongside the change that
 * produced it.
 */
export function resolveSourceSnapshotPath(testFilePath: string | undefined): string {
  if (!testFilePath) {
    throw new Error('Cannot resolve a snapshot path without a test file path');
  }
  const root = getModuleRootPath(BASE_DRIVER_MODULE_NAME, testFilePath);
  const relativePath = nodePath.relative(nodePath.join(root, 'build', 'test'), testFilePath);
  return `${nodePath.join(root, 'test', relativePath).replace(/\.js$/, '.ts')}.snapshot`;
}

/**
 * Build Appium server URLs for tests.
 *
 * Call with `(address, port)` to get `(session, pathname) => url`, or pass all four
 * arguments at once. Use `''` when session or pathname is omitted.
 */
export function createAppiumURL(address: string, port: string | number): (session: string, pathname: string) => string;
export function createAppiumURL(address: string, port: string | number, session: string, pathname: string): string;
export function createAppiumURL(
  address: string,
  port: string | number,
  session?: string,
  pathname?: string,
): string | ((session: string, pathname: string) => string) {
  const urlFor = (sess: string, path: string) => buildAppiumURL(address, port, sess, path);
  if (arguments.length === 2) {
    return urlFor;
  }
  return urlFor(session!, pathname!);
}

function buildAppiumURL(address: string, port: string | number, session: string, pathname: string): string {
  let base = address;
  if (!/^https?:\/\//.test(base)) {
    base = `http://${base}`;
  }
  let path = session ? `session/${session}` : '';
  if (pathname) {
    path = `${path}/${pathname}`;
  }
  return new URL(path, `${base}:${port}`).href;
}

/** In-memory socket that records the bytes written by the idempotency middleware. */
export interface MockSocket {
  writable: boolean;
  destroyed: boolean;
  written: Buffer[];
  write: (chunk: string | Uint8Array, encoding?: BufferEncoding | (() => void), cb?: () => void) => boolean;
}

/** Mutable state behind `res`, including its socket, response body and completion signal. */
export interface MockExpressResponse {
  res: Response;
  emitter: EventEmitter;
  socket: MockSocket | null;
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: unknown;
  sentBody?: string;
  ended: boolean;
  writableFinished: boolean;
  destroyed: boolean;
  closed: boolean;
  done: Promise<void>;
}

/**
 * Create an in-memory Express-compatible {@link Request} stub for protocol unit tests.
 */
export function createMockReq(overrides: Partial<Request> = {}): Request {
  return {
    method: 'GET',
    path: '/status',
    originalUrl: '/status',
    params: {},
    headers: {},
    body: {},
    ...overrides,
  } as unknown as Request;
}

/**
 * Create an in-memory Express-compatible {@link Response} stub backed by an {@link EventEmitter}
 * and optional mock socket. Shared across protocol middleware and route-handler unit tests.
 */
export function createMockRes(opts?: {noSocket?: boolean; disconnected?: boolean}): MockExpressResponse {
  const emitter = new EventEmitter();
  const {promise: done, resolve: resolveDone} = Promise.withResolvers<void>();
  const disconnected = Boolean(opts?.disconnected);
  const state: MockExpressResponse = {
    res: null as unknown as Response,
    emitter,
    socket: opts?.noSocket ? null : createMockSocket(disconnected),
    statusCode: 200,
    headers: {},
    body: undefined,
    sentBody: undefined,
    ended: false,
    writableFinished: false,
    destroyed: disconnected,
    closed: disconnected,
    done,
  };

  const finishResponse = () => {
    state.writableFinished = true;
    state.ended = true;
    emitter.emit('finish');
    state.closed = true;
    emitter.emit('close');
    resolveDone();
  };

  defineStateAccessors(emitter, state, MOCK_RES_STATE_KEYS);
  const res = Object.assign(emitter, {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    set(key: string | Record<string, string | string[]>, value?: string | string[]) {
      if (typeof key === 'string' && value !== undefined) {
        state.headers[key.toLowerCase()] = value;
      } else if (typeof key === 'object') {
        for (const [k, v] of Object.entries(key)) {
          state.headers[k.toLowerCase()] = v;
        }
      }
      return res;
    },
    setHeader(key: string, value: string | string[]) {
      return res.set(key, value);
    },
    getHeaders() {
      return {...state.headers};
    },
    json(payload: unknown) {
      if (!state.headers['content-type']) {
        state.headers['content-type'] = 'application/json; charset=utf-8';
      }
      return res.send(JSON.stringify(payload));
    },
    send(payload: unknown) {
      if (typeof payload === 'string') {
        state.sentBody = payload;
        try {
          state.body = JSON.parse(payload);
        } catch {
          state.body = payload;
        }
      } else {
        state.body = payload;
      }
      finishResponse();
      return res;
    },
    end() {
      finishResponse();
      return res;
    },
  });

  state.res = res as unknown as Response;
  return state;
}

const MOCK_RES_STATE_KEYS = ['statusCode', 'writableFinished', 'destroyed', 'closed', 'socket'] as const;

function createMockSocket(disconnected: boolean): MockSocket {
  const written: Buffer[] = [];
  return {
    writable: !disconnected,
    destroyed: disconnected,
    written,
    write(chunk, encoding, cb) {
      const enc = typeof encoding === 'string' ? encoding : undefined;
      const callback = typeof encoding === 'function' ? encoding : cb;
      written.push(typeof chunk === 'string' ? Buffer.from(chunk, enc) : Buffer.from(chunk));
      callback?.();
      return true;
    },
  };
}

function defineStateAccessors<T extends object, K extends keyof T>(target: object, state: T, keys: readonly K[]): void {
  for (const key of keys) {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      get: () => state[key],
      set(value: T[K]) {
        state[key] = value;
      },
    });
  }
}
