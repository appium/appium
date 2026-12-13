import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {Request} from 'express';

import {handleIdempotency, preserveIdempotentSessionResponse} from '../../../lib/protocol/idempotency.js';
import {createMockReq, createMockRes} from '../../helpers.js';

let keyCounter = 0;
function uniqueKey(prefix: string): string {
  keyCounter += 1;
  return `unit-idem-${prefix}-${keyCounter}`;
}

function createIdemReq(overrides: Partial<Request> = {}): Request {
  return createMockReq({method: 'POST', path: '/session', ...overrides});
}

describe('protocol/idempotency', function () {
  it('should call next() without caching when header is missing, empty, or method is not monitored', async function () {
    for (const req of [
      createIdemReq({method: 'POST', headers: {}}),
      createIdemReq({method: 'POST', headers: {'x-idempotency-key': ''}}),
      createIdemReq({method: 'GET', headers: {'x-idempotency-key': uniqueKey('get')}}),
      createIdemReq({method: 'DELETE', headers: {'x-idempotency-key': uniqueKey('delete')}}),
    ]) {
      let nextCalls = 0;
      const mockRes = createMockRes();
      const originalWrite = mockRes.socket!.write;
      await handleIdempotency(req, mockRes.res, () => {
        nextCalls += 1;
      });
      assert.equal(nextCalls, 1);
      assert.strictEqual(mockRes.socket!.write, originalWrite);
      assert.equal(mockRes.emitter.listenerCount('finish'), 0);
    }
  });

  it('should skip caching when res.socket is absent', async function () {
    const key = uniqueKey('nosock');
    let nextCalls = 0;
    const noSockRes = createMockRes({noSocket: true});
    await handleIdempotency(createIdemReq({headers: {'x-idempotency-key': key}}), noSockRes.res, () => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 1);
    assert.equal(noSockRes.emitter.listenerCount('finish'), 0);

    // A follow-up request with the same key must still hit next() rather than wait on or replay a cached entry
    let followUpNext = 0;
    await handleIdempotency(createIdemReq({headers: {'x-idempotency-key': key}}), createMockRes().res, () => {
      followUpNext += 1;
    });
    assert.equal(followUpNext, 1);
  });

  it('should capture socket writes and replay the cached buffer for matching POST/PATCH requests', async function () {
    const key = uniqueKey('replay');
    const req1 = createIdemReq({method: 'PATCH', path: '/session/1/settings', headers: {'x-idempotency-key': [key]}});
    const res1 = createMockRes();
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

    const req2 = createIdemReq({method: 'PATCH', path: '/session/1/settings', headers: {'x-idempotency-key': key}});
    const res2 = createMockRes();
    let next2 = 0;
    await handleIdempotency(req2, res2.res, () => {
      next2 += 1;
    });
    assert.equal(next2, 0);
    assert.equal(Buffer.concat(res2.socket!.written).toString('utf8'), 'HTTP/1.1 200 OK\r\n\r\n{"value":42}');
  });

  it('should bypass cache when the same idempotency key is reused for a different method or path', async function () {
    const key = uniqueKey('mismatch');
    const res1 = createMockRes();
    await handleIdempotency(
      createIdemReq({method: 'POST', path: '/a', headers: {'x-idempotency-key': key}}),
      res1.res,
      () => {},
    );
    res1.socket!.write('ok');
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    let nextDiffPath = 0;
    await handleIdempotency(
      createIdemReq({method: 'POST', path: '/b', headers: {'x-idempotency-key': key}}),
      createMockRes().res,
      () => {
        nextDiffPath += 1;
      },
    );
    assert.equal(nextDiffPath, 1);

    let nextDiffMethod = 0;
    await handleIdempotency(
      createIdemReq({method: 'PATCH', path: '/a', headers: {'x-idempotency-key': key}}),
      createMockRes().res,
      () => {
        nextDiffMethod += 1;
      },
    );
    assert.equal(nextDiffMethod, 1);
  });

  it('should ignore duplicate requests whose response is already destroyed or whose socket is non-writable', async function () {
    const key = uniqueKey('destroyed-dup');
    const res1 = createMockRes();
    await handleIdempotency(createIdemReq({headers: {'x-idempotency-key': key}}), res1.res, () => {});
    res1.socket!.write('cached');
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    const destroyedOnly = createMockRes();
    destroyedOnly.destroyed = true;
    assert.equal(destroyedOnly.socket!.writable, true);
    let nextDestroyed = 0;
    await handleIdempotency(createIdemReq({headers: {'x-idempotency-key': key}}), destroyedOnly.res, () => {
      nextDestroyed += 1;
    });
    assert.equal(nextDestroyed, 0);
    assert.equal(destroyedOnly.socket!.written.length, 0);

    const nonWritableOnly = createMockRes();
    nonWritableOnly.socket!.writable = false;
    assert.equal(nonWritableOnly.destroyed, false);
    let nextNonWritable = 0;
    await handleIdempotency(createIdemReq({headers: {'x-idempotency-key': key}}), nonWritableOnly.res, () => {
      nextNonWritable += 1;
    });
    assert.equal(nextNonWritable, 0);
    assert.equal(nonWritableOnly.socket!.written.length, 0);
  });

  it('should queue concurrent retries and replay to active waiters while skipping closed, destroyed, or non-writable waiters', async function () {
    const key = uniqueKey('concurrent');
    const req = createIdemReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockRes();
    await handleIdempotency(req, res1.res, () => {});

    const res2 = createMockRes();
    const res3 = createMockRes();
    const res4 = createMockRes();
    const res5 = createMockRes();
    let next2 = 0;
    let next3 = 0;
    let next4 = 0;
    let next5 = 0;
    await handleIdempotency(req, res2.res, () => {
      next2 += 1;
    });
    await handleIdempotency(req, res3.res, () => {
      next3 += 1;
    });
    await handleIdempotency(req, res4.res, () => {
      next4 += 1;
    });
    await handleIdempotency(req, res5.res, () => {
      next5 += 1;
    });

    // res3 emits close before res1 completes (exercising onClose removal)
    res3.destroyed = true;
    res3.socket!.writable = false;
    res3.emitter.emit('close');

    // res4 and res5 stay registered (no close event) to exercise each disjunct in onReady
    res4.destroyed = true;
    assert.equal(res4.socket!.writable, true);
    assert.equal(res4.emitter.listenerCount('close'), 1);
    res5.socket!.writable = false;
    assert.equal(res5.destroyed, false);
    assert.equal(res5.emitter.listenerCount('close'), 1);

    res1.socket!.write('shared-response');
    res1.writableFinished = true;
    res1.emitter.emit('finish');
    await new Promise((r) => setImmediate(r));

    assert.equal(next2, 0);
    assert.equal(next3, 0);
    assert.equal(next4, 0);
    assert.equal(next5, 0);
    assert.equal(Buffer.concat(res2.socket!.written).toString('utf8'), 'shared-response');
    assert.equal(res3.socket!.written.length, 0);
    assert.equal(res4.socket!.written.length, 0);
    assert.equal(res4.emitter.listenerCount('close'), 0);
    assert.equal(res5.socket!.written.length, 0);
    assert.equal(res5.emitter.listenerCount('close'), 0);
  });

  it('should let a waiting retry take over when the initial request disconnects before finishing', async function () {
    const key = uniqueKey('takeover');
    const req = createIdemReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockRes();
    await handleIdempotency(req, res1.res, () => {});

    const res2 = createMockRes();
    let next2 = 0;
    await handleIdempotency(req, res2.res, () => {
      next2 += 1;
    });
    assert.equal(next2, 0);

    // First client aborts before writableFinished
    res1.emitter.emit('close');
    await new Promise((r) => setImmediate(r));

    assert.equal(next2, 1);
  });

  it('should drop responses exceeding 1 MiB from the cache instead of storing them', async function () {
    const key = uniqueKey('oversized');
    const req = createIdemReq({headers: {'x-idempotency-key': key}});

    const res1 = createMockRes();
    await handleIdempotency(req, res1.res, () => {});
    res1.socket!.write(Buffer.alloc(1024 * 1024 + 10, 65));
    res1.writableFinished = true;
    res1.emitter.emit('finish');

    let next2 = 0;
    await handleIdempotency(req, createMockRes().res, () => {
      next2 += 1;
    });
    assert.equal(next2, 1);
  });

  it('should preserve session responses for retries even after the initial client disconnects', async function () {
    assert.equal(preserveIdempotentSessionResponse(createMockRes().res), undefined);

    const key = uniqueKey('preserve-session');
    const req = createIdemReq({path: '/session', headers: {'x-idempotency-key': key}});

    const res1 = createMockRes();
    await handleIdempotency(req, res1.res, () => {});
    const abandonIfDisconnected = preserveIdempotentSessionResponse(res1.res);
    assert.equal(typeof abandonIfDisconnected, 'function');

    // A retry connects while session creation is still in progress
    const res2 = createMockRes();
    await handleIdempotency(req, res2.res, () => {
      assert.fail('retry should wait for preserved session response');
    });

    // Initial client disconnects; retry is still waiting, so session must NOT be abandoned
    res1.destroyed = true;
    res1.socket!.writable = false;
    res1.emitter.emit('close');
    assert.equal(abandonIfDisconnected!(), false);

    res1.statusCode = 201;
    res1.headers['content-type'] = 'application/json; charset=utf-8';
    res1.res.send('{"value":{"sessionId":"sid-preserved"}}');
    await new Promise((r) => setImmediate(r));

    assert.equal(res2.statusCode, 201);
    assert.equal(res2.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(res2.sentBody, '{"value":{"sessionId":"sid-preserved"}}');

    // A later third request also replays the preserved SessionResponse directly
    const res3 = createMockRes();
    await handleIdempotency(req, res3.res, () => {
      assert.fail('third request should replay cached session response');
    });
    assert.equal(res3.statusCode, 201);
    assert.equal(res3.sentBody, '{"value":{"sessionId":"sid-preserved"}}');
  });

  it('should report abandonment when both initial and pending session clients have disconnected', async function () {
    const key = uniqueKey('preserve-abandon');
    const req = createIdemReq({path: '/session', headers: {'x-idempotency-key': key}});

    const res1 = createMockRes();
    await handleIdempotency(req, res1.res, () => {});
    const abandonIfDisconnected = preserveIdempotentSessionResponse(res1.res)!;

    // Still connected -> do not abandon
    assert.equal(abandonIfDisconnected(), false);

    // Disconnect via res.destroyed alone (leaving socket.writable intact to exercise the res.destroyed check)
    res1.destroyed = true;
    assert.equal(res1.res.destroyed, true);
    assert.equal(abandonIfDisconnected(), true);

    let nextAfterAbandon = 0;
    await handleIdempotency(req, createMockRes().res, () => {
      nextAfterAbandon += 1;
    });
    assert.equal(nextAfterAbandon, 1);
  });
});
