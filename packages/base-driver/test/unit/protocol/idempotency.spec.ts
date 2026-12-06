import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {describe, it} from 'node:test';

import type {Request, Response} from 'express';

import {handleIdempotency, preserveIdempotentSessionResponse} from '../../../lib/protocol/idempotency.js';

let keyCounter = 0;
function uniqueKey(prefix: string): string {
  keyCounter += 1;
  return `unit-idem-${prefix}-${keyCounter}`;
}

interface MockSocket {
  writable: boolean;
  destroyed: boolean;
  written: Buffer[];
  write: (chunk: string | Uint8Array, encoding?: any, cb?: any) => boolean;
}

interface MockIdemResponse {
  res: Response;
  emitter: EventEmitter;
  socket: MockSocket | null;
  statusCode: number;
  headers: Record<string, string | string[]>;
  sentBody?: string;
  writableFinished: boolean;
  destroyed: boolean;
}

function createMockIdemRes(opts?: {noSocket?: boolean; destroyed?: boolean}): MockIdemResponse {
  const emitter = new EventEmitter();
  const written: Buffer[] = [];

  const socket: MockSocket | null = opts?.noSocket
    ? null
    : {
        writable: !opts?.destroyed,
        destroyed: Boolean(opts?.destroyed),
        written,
        write(chunk: string | Uint8Array, encoding?: any, cb?: any): boolean {
          let callback = cb;
          let enc = encoding;
          if (typeof enc === 'function') {
            callback = enc;
            enc = undefined;
          }
          written.push(typeof chunk === 'string' ? Buffer.from(chunk, enc) : Buffer.from(chunk));
          callback?.();
          return true;
        },
      };

  const state: MockIdemResponse = {
    res: null as unknown as Response,
    emitter,
    socket,
    statusCode: 200,
    headers: {},
    sentBody: undefined,
    writableFinished: false,
    destroyed: Boolean(opts?.destroyed),
  };

  const res = Object.assign(emitter, {
    get statusCode() {
      return state.statusCode;
    },
    set statusCode(code: number) {
      state.statusCode = code;
    },
    get writableFinished() {
      return state.writableFinished;
    },
    set writableFinished(v: boolean) {
      state.writableFinished = v;
    },
    get destroyed() {
      return state.destroyed;
    },
    set destroyed(v: boolean) {
      state.destroyed = v;
    },
    get socket() {
      return state.socket;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    set(headers: Record<string, string | string[]>) {
      Object.assign(state.headers, headers);
      return res;
    },
    getHeaders() {
      return {...state.headers};
    },
    send(body: string) {
      state.sentBody = body;
      state.writableFinished = true;
      return res;
    },
  });

  state.res = res as unknown as Response;
  return state;
}

function createMockReq(overrides: Partial<Request> = {}): Request {
  return {
    method: 'POST',
    path: '/session',
    headers: {},
    ...overrides,
  } as unknown as Request;
}

describe('protocol/idempotency', function () {
  it('should call next() without caching when header is missing, empty, or method is not monitored', async function () {
    for (const req of [
      createMockReq({method: 'POST', headers: {}}),
      createMockReq({method: 'POST', headers: {'x-idempotency-key': ''}}),
      createMockReq({method: 'GET', headers: {'x-idempotency-key': uniqueKey('get')}}),
      createMockReq({method: 'DELETE', headers: {'x-idempotency-key': uniqueKey('delete')}}),
    ]) {
      let nextCalls = 0;
      const mockRes = createMockIdemRes();
      await handleIdempotency(req, mockRes.res, () => {
        nextCalls += 1;
      });
      assert.equal(nextCalls, 1);
    }
  });

  it('should skip caching when res.socket is absent', async function () {
    const key = uniqueKey('nosock');
    let nextCalls = 0;
    await handleIdempotency(
      createMockReq({headers: {'x-idempotency-key': key}}),
      createMockIdemRes({noSocket: true}).res,
      () => {
        nextCalls += 1;
      },
    );
    assert.equal(nextCalls, 1);
  });

  it('should capture socket writes and replay the cached buffer for matching POST/PATCH requests', async function () {
    const key = uniqueKey('replay');
    const req1 = createMockReq({method: 'PATCH', path: '/session/1/settings', headers: {'x-idempotency-key': [key]}});
    const res1 = createMockIdemRes();
    let next1 = 0;
    await handleIdempotency(req1, res1.res, () => {
      next1 += 1;
    });
    assert.equal(next1, 1);

    let cbCalled = false;
    res1.socket!.write('HTTP/1.1 200 OK\r\n\r\n', () => {
      cbCalled = true;
    });
    res1.socket!.write(Buffer.from('{"value":42}'));
    assert.equal(cbCalled, true);
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    const req2 = createMockReq({method: 'PATCH', path: '/session/1/settings', headers: {'x-idempotency-key': key}});
    const res2 = createMockIdemRes();
    let next2 = 0;
    await handleIdempotency(req2, res2.res, () => {
      next2 += 1;
    });
    assert.equal(next2, 0);
    assert.equal(Buffer.concat(res2.socket!.written).toString('utf8'), 'HTTP/1.1 200 OK\r\n\r\n{"value":42}');
  });

  it('should bypass cache when the same idempotency key is reused for a different method or path', async function () {
    const key = uniqueKey('mismatch');
    const res1 = createMockIdemRes();
    await handleIdempotency(
      createMockReq({method: 'POST', path: '/a', headers: {'x-idempotency-key': key}}),
      res1.res,
      () => {},
    );
    res1.socket!.write('ok');
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    let nextDiffPath = 0;
    await handleIdempotency(
      createMockReq({method: 'POST', path: '/b', headers: {'x-idempotency-key': key}}),
      createMockIdemRes().res,
      () => {
        nextDiffPath += 1;
      },
    );
    assert.equal(nextDiffPath, 1);

    let nextDiffMethod = 0;
    await handleIdempotency(
      createMockReq({method: 'PATCH', path: '/a', headers: {'x-idempotency-key': key}}),
      createMockIdemRes().res,
      () => {
        nextDiffMethod += 1;
      },
    );
    assert.equal(nextDiffMethod, 1);
  });

  it('should ignore duplicate requests whose socket is already destroyed or non-writable', async function () {
    const key = uniqueKey('destroyed-dup');
    const res1 = createMockIdemRes();
    await handleIdempotency(createMockReq({headers: {'x-idempotency-key': key}}), res1.res, () => {});
    res1.socket!.write('cached');
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    const res2 = createMockIdemRes({destroyed: true});
    let next2 = 0;
    await handleIdempotency(createMockReq({headers: {'x-idempotency-key': key}}), res2.res, () => {
      next2 += 1;
    });
    assert.equal(next2, 0);
    assert.equal(res2.socket!.written.length, 0);
  });

  it('should queue concurrent retries and replay to active waiters while skipping closed waiters', async function () {
    const key = uniqueKey('concurrent');
    const req = createMockReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockIdemRes();
    await handleIdempotency(req, res1.res, () => {});

    const res2 = createMockIdemRes();
    const res3 = createMockIdemRes();
    let next2 = 0;
    let next3 = 0;
    await handleIdempotency(req, res2.res, () => {
      next2 += 1;
    });
    await handleIdempotency(req, res3.res, () => {
      next3 += 1;
    });

    // res3 disconnects before res1 completes
    res3.destroyed = true;
    res3.socket!.writable = false;
    res3.emitter.emit('close');

    res1.socket!.write('shared-response');
    res1.writableFinished = true;
    res1.emitter.emit('finish');
    await Promise.resolve();

    assert.equal(next2, 0);
    assert.equal(next3, 0);
    assert.equal(Buffer.concat(res2.socket!.written).toString('utf8'), 'shared-response');
    assert.equal(res3.socket!.written.length, 0);
  });

  it('should let a waiting retry take over when the initial request disconnects before finishing', async function () {
    const key = uniqueKey('takeover');
    const req = createMockReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockIdemRes();
    await handleIdempotency(req, res1.res, () => {});

    const res2 = createMockIdemRes();
    let next2 = 0;
    await handleIdempotency(req, res2.res, () => {
      next2 += 1;
    });
    assert.equal(next2, 0);

    // First client aborts before writableFinished
    res1.emitter.emit('close');
    await Promise.resolve();

    assert.equal(next2, 1);
  });

  it('should drop responses exceeding 1 MiB from the cache instead of storing them', async function () {
    const key = uniqueKey('oversized');
    const req = createMockReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockIdemRes();
    await handleIdempotency(req, res1.res, () => {});
    res1.socket!.write(Buffer.alloc(1024 * 1024 + 10, 65));
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    let next2 = 0;
    await handleIdempotency(req, createMockIdemRes().res, () => {
      next2 += 1;
    });
    assert.equal(next2, 1);
  });

  it('should preserve session responses for retries even after the initial client disconnects', async function () {
    assert.equal(preserveIdempotentSessionResponse(createMockIdemRes().res), undefined);

    const key = uniqueKey('preserve-session');
    const req = createMockReq({path: '/session', headers: {'x-idempotency-key': key}});

    const res1 = createMockIdemRes();
    await handleIdempotency(req, res1.res, () => {});
    const abandonIfDisconnected = preserveIdempotentSessionResponse(res1.res);
    assert.equal(typeof abandonIfDisconnected, 'function');

    // A retry connects while session creation is still in progress
    const res2 = createMockIdemRes();
    await handleIdempotency(req, res2.res, () => {
      assert.fail('retry should wait for preserved session response');
    });

    // Initial client disconnects; retry is still waiting, so session must NOT be abandoned
    res1.destroyed = true;
    res1.socket!.writable = false;
    res1.emitter.emit('close');
    assert.equal(abandonIfDisconnected!(), false);

    res1.statusCode = 200;
    res1.headers['content-type'] = 'application/json; charset=utf-8';
    res1.res.send('{"value":{"sessionId":"sid-preserved"}}');
    await Promise.resolve();

    assert.equal(res2.statusCode, 200);
    assert.equal(res2.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(res2.sentBody, '{"value":{"sessionId":"sid-preserved"}}');

    // A later third request also replays the preserved SessionResponse directly
    const res3 = createMockIdemRes();
    await handleIdempotency(req, res3.res, () => {
      assert.fail('third request should replay cached session response');
    });
    assert.equal(res3.statusCode, 200);
    assert.equal(res3.sentBody, '{"value":{"sessionId":"sid-preserved"}}');
  });

  it('should report abandonment when both initial and pending session clients have disconnected', async function () {
    const key = uniqueKey('preserve-abandon');
    const req = createMockReq({path: '/session', headers: {'x-idempotency-key': key}});

    const res1 = createMockIdemRes();
    await handleIdempotency(req, res1.res, () => {});
    const abandonIfDisconnected = preserveIdempotentSessionResponse(res1.res)!;

    // Still connected -> do not abandon
    assert.equal(abandonIfDisconnected(), false);

    // Disconnect -> abandon returns true and clears cache
    res1.destroyed = true;
    res1.socket!.writable = false;
    assert.equal(abandonIfDisconnected(), true);

    let nextAfterAbandon = 0;
    await handleIdempotency(req, createMockIdemRes().res, () => {
      nextAfterAbandon += 1;
    });
    assert.equal(nextAfterAbandon, 1);
  });
});
