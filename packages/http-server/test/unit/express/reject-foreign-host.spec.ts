import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import sinon from 'sinon';

import {log} from '../../../lib/logger.js';
import {createHostValidator, rejectForeignHosts} from '../../../lib/middleware/index.js';

function fakeRes() {
  const res: any = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

function runMiddleware(host: string | undefined, allowed: string[] = []): Promise<{nextCalled: boolean; res: any}> {
  return new Promise((resolve) => {
    const res = fakeRes();
    const mw = rejectForeignHosts(createHostValidator(allowed));
    const req: any = {headers: host === undefined ? {} : {host}, url: '/status'};
    void mw(req, res, () => resolve({nextCalled: true, res}));
    setImmediate(() => resolve({nextCalled: false, res}));
  });
}

describe('rejectForeignHosts', function () {
  it('should allow IP-literal hosts', async function () {
    assert.strictEqual((await runMiddleware('127.0.0.1:4723')).nextCalled, true);
    assert.strictEqual((await runMiddleware('192.168.1.10:4723')).nextCalled, true);
    assert.strictEqual((await runMiddleware('[::1]:4723')).nextCalled, true);
  });

  it('should allow loopback names', async function () {
    assert.strictEqual((await runMiddleware('localhost:4723')).nextCalled, true);
    assert.strictEqual((await runMiddleware('foo.localhost:4723')).nextCalled, true);
  });

  it('should allow loopback names with a trailing dot', async function () {
    assert.strictEqual((await runMiddleware('localhost.:4723')).nextCalled, true);
    assert.strictEqual((await runMiddleware('myhost.local.:4723', ['myhost.local'])).nextCalled, true);
  });

  it('should allow configured hostnames', async function () {
    assert.strictEqual((await runMiddleware('MyHost.local:4723', ['myhost.local'])).nextCalled, true);
  });

  it('should allow configured hostnames with a trailing dot on either side', async function () {
    assert.strictEqual((await runMiddleware('myhost.local:4723', ['myhost.local.'])).nextCalled, true);
    assert.strictEqual((await runMiddleware('myhost.local.:4723', ['myhost.local.'])).nextCalled, true);
  });

  it('should allow requests without a Host header', async function () {
    assert.strictEqual((await runMiddleware(undefined)).nextCalled, true);
  });

  it('should reject an empty Host header', async function () {
    const {nextCalled, res} = await runMiddleware('');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject non-hostname values that merely end in .localhost', async function () {
    for (const host of ['evil.com@x.localhost:4723', 'evil.com/.localhost:4723', 'a b.localhost:4723']) {
      const {nextCalled, res} = await runMiddleware(host);
      assert.strictEqual(nextCalled, false, host);
      assert.strictEqual(res.statusCode, 403, host);
    }
  });

  it('should reject unbracketed IPv6 literals', async function () {
    for (const host of ['::1', '::1:4723', '2001:db8::1', '2001:db8::1:4723', '::ffff:127.0.0.1']) {
      const {nextCalled, res} = await runMiddleware(host);
      assert.strictEqual(nextCalled, false, host);
      assert.strictEqual(res.statusCode, 403, host);
    }
  });

  it('should escape control characters in the rejection warning', async function () {
    const warn = sinon.stub(log, 'warn');
    try {
      const {nextCalled, res} = await runMiddleware('evil\u0085host');
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(warn.callCount, 1);
      const message = String(warn.firstCall.args[0]);
      assert.ok(!message.includes('\u0085'), 'raw U+0085 must not reach the log');
      assert.ok(message.includes('\\u0085'), 'U+0085 should be escaped');
    } finally {
      warn.restore();
    }
  });

  it('should rate-limit repeated rejection warnings per validator', async function () {
    const clock = sinon.useFakeTimers({now: 1_000_000, toFake: ['Date']});
    const warn = sinon.stub(log, 'warn');
    try {
      const mw = rejectForeignHosts(createHostValidator([]));
      const run = (host: string) =>
        new Promise<number>((resolve) => {
          const res = fakeRes();
          const req: any = {headers: {host}, url: '/status'};
          void mw(req, res, () => resolve(200));
          setImmediate(() => resolve(res.statusCode));
        });
      for (let i = 0; i < 20; i++) {
        assert.strictEqual(await run(`evil-${i}.example`), 403);
      }
      assert.strictEqual(warn.callCount, 1);
      clock.tick(10_000);
      assert.strictEqual(await run('evil-again.example'), 403);
      assert.strictEqual(warn.callCount, 2);
      assert.match(String(warn.secondCall.args[0]), /\(19 similar warning\(s\) suppressed\)/);
    } finally {
      warn.restore();
      clock.restore();
    }
  });

  it('should reject a bracketed IPv6 literal with a zone id', async function () {
    const {nextCalled, res} = await runMiddleware('[::1%evil.com]:80');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject foreign hostnames (DNS rebinding)', async function () {
    const {nextCalled, res} = await runMiddleware('evil.example:4723');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual((res.body as any)?.value?.error, 'unknown error');
    assert.strictEqual((res.body as any)?.value?.message, 'Invalid Host header');
  });

  it('should reject lookalike hostnames that merely contain an allowed name', async function () {
    const {nextCalled, res} = await runMiddleware('myhost.local.evil.example:4723', ['myhost.local']);
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject an unterminated bracketed host', async function () {
    const {nextCalled, res} = await runMiddleware('[::1:4723');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject a non-IPv6 literal inside brackets', async function () {
    const {nextCalled, res} = await runMiddleware('[localhost]:4723');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject trailing characters after a bracketed host', async function () {
    const {nextCalled, res} = await runMiddleware('[::1]evil.example');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject a non-numeric port after a bracketed host', async function () {
    const {nextCalled, res} = await runMiddleware('[::1]:junk');
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });

  it('should reject a bracketed allowed hostname instead of shrinking to it', async function () {
    const {nextCalled, res} = await runMiddleware('[myhost.local]:4723', ['myhost.local']);
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
  });
});
