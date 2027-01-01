import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {jsonParseErrors} from '@appium/base-driver';
import {match} from 'path-to-regexp';
import sinon from 'sinon';

import {log} from '../../../lib/logger.js';
import {
  allowCrossDomain,
  catch404Handler,
  catchAllHandler,
  defaultToJSONContentType,
  handleLogContext,
  parseJsonBody,
  rejectBrowserOrigin,
  tryHandleWebSocketUpgrade,
  unknownMethodHandler,
} from '../../../lib/middleware/index.js';

/** A response double recording what the middleware sent */
function mockResponse(headersSent = false) {
  const res: any = {headersSent};
  for (const name of ['status', 'set', 'header']) {
    res[name] = sinon.stub().returnsThis();
  }
  res.json = sinon.spy();
  res.end = sinon.spy();
  res.sendStatus = sinon.spy();
  return res;
}

/** A request whose body is streamed to body-parser */
function jsonRequest(body: string, headers: Record<string, string> = {}): any {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    method: 'POST',
    url: '/session',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      ...headers,
    },
  });
}

describe('middleware', function () {
  describe('WebSocket upgrades', function () {
    for (const path of ['/bidi/%FF', '/bidi/%', '/bidi/a%2Fb?query=1']) {
      it(`should match ${path} without decoding unused route parameters`, function () {
        const handleUpgrade = sinon.spy();
        const req = {headers: {upgrade: 'websocket'}, url: path};
        assert.equal(
          tryHandleWebSocketUpgrade({
            req: req as any,
            socket: {} as any,
            head: Buffer.alloc(0),
            webSocketsMapping: {'/bidi/:sessionId': {handleUpgrade} as any},
          }),
          true,
        );
        assert.equal(handleUpgrade.calledOnce, true);
      });
    }

    it('should reject an upgrade with an Origin header unless CORS is allowed', function () {
      const handleUpgrade = sinon.spy();
      const end = sinon.spy();
      const req = {headers: {upgrade: 'websocket', origin: 'https://evil.example'}, url: '/bidi'};
      const opts = {
        req: req as any,
        socket: {end} as any,
        head: Buffer.alloc(0),
        webSocketsMapping: {'/bidi': {handleUpgrade} as any},
      };
      assert.equal(tryHandleWebSocketUpgrade(opts), true);
      assert.equal(end.calledOnce, true);
      assert.match(end.firstCall.args[0], /^HTTP\/1\.1 403/);
      assert.equal(handleUpgrade.called, false);

      assert.equal(tryHandleWebSocketUpgrade({...opts, socket: {} as any, allowCors: true}), true);
      assert.equal(handleUpgrade.calledOnce, true);
    });

    it('should consume and close an upgrade whose handler throws', function () {
      const destroy = sinon.spy();
      const handleUpgrade = sinon.stub().throws(new Error('upgrade failed'));
      assert.equal(
        tryHandleWebSocketUpgrade({
          req: {headers: {upgrade: 'websocket'}, url: '/bidi/session'} as any,
          socket: {destroy} as any,
          head: Buffer.alloc(0),
          webSocketsMapping: {'/bidi/:sessionId': {handleUpgrade} as any},
        }),
        true,
      );
      assert.equal(destroy.calledOnce, true);
    });
  });
  describe('rejectBrowserOrigin', function () {
    function run(method: string, origin?: string) {
      const json = sinon.spy();
      const res = {status: sinon.stub().returnsThis(), json};
      const next = sinon.spy();
      rejectBrowserOrigin(
        {method, path: '/appium/storage/reset', headers: origin ? {origin} : {}} as any,
        res as any,
        next,
      );
      return {res, next};
    }

    it('should reject state-changing requests with an Origin header', function () {
      const {res, next} = run('POST', 'https://evil.example');
      assert.equal(res.status.calledWith(403), true);
      assert.equal(next.called, false);
    });

    it('should pass requests without an Origin header and safe methods', function () {
      assert.equal(run('POST').next.calledOnce, true);
      assert.equal(run('GET', 'https://evil.example').next.calledOnce, true);
    });
  });

  describe('match', function () {
    it('should match static path pattern', function () {
      const pathname = '/ws/session/1234/appium/device/syslog';
      const url = 'ws://127.0.0.1:8000/ws/session/1234/appium/device/syslog';
      const currentPathname = new URL(url).pathname;
      assert.notStrictEqual(match(pathname)(currentPathname), false);
    });

    it('should match dynamic path pattern', function () {
      const pathname = '/ws/session/:sessionId/appium/device/syslog';
      const url = 'ws://127.0.0.1:8000/ws/session/1234/appium/device/syslog';
      const currentPathname = new URL(url).pathname;
      assert.notStrictEqual(match(pathname)(currentPathname), false);
    });
  });

  describe('handleLogContext', function () {
    let req: any;
    let res: any;
    let next: sinon.SinonSpy;
    let updateAsyncContextStub: sinon.SinonStub;

    beforeEach(function () {
      req = {
        headers: {},
        url: '/some/path',
        path: '/some/path',
      };
      res = {};
      next = sinon.spy();
      updateAsyncContextStub = sinon.stub(log, 'updateAsyncContext');
    });

    afterEach(function () {
      updateAsyncContextStub.restore();
    });

    it('should not extract a sessionId smuggled in the query string', function () {
      req.url = '/status?_=/session/aaaaaaaa/receive_async_response';
      req.path = '/status';

      handleLogContext(req, res, next);

      assert.strictEqual(updateAsyncContextStub.calledOnce, true);
      assert.strictEqual(updateAsyncContextStub.firstCall.args[0].sessionId, undefined);
    });

    it('should use provided x-request-id header', function () {
      const testRequestId = '123-test-id';
      req.headers['x-request-id'] = testRequestId;

      handleLogContext(req, res, next);

      assert.strictEqual(updateAsyncContextStub.calledOnce, true);
      assert.strictEqual(updateAsyncContextStub.firstCall.args[0].requestId, testRequestId);
      assert.strictEqual(next.calledOnce, true);
    });

    it('should handle x-request-id when provided as array', function () {
      const testRequestId = '123-test-id';
      req.headers['x-request-id'] = [testRequestId, 'ignored-id'];

      handleLogContext(req, res, next);

      assert.strictEqual(updateAsyncContextStub.calledOnce, true);
      assert.strictEqual(updateAsyncContextStub.firstCall.args[0].requestId, testRequestId);
      assert.strictEqual(next.calledOnce, true);
    });

    it('should generate uuid when x-request-id is not provided', function () {
      handleLogContext(req, res, next);

      assert.strictEqual(updateAsyncContextStub.calledOnce, true);
      assert.ok(Object.hasOwn(updateAsyncContextStub.firstCall.args[0], 'requestId'));
      assert.match(
        updateAsyncContextStub.firstCall.args[0].requestId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      assert.strictEqual(next.calledOnce, true);
    });
  });

  describe('allowCrossDomain', function () {
    it('should set the CORS headers and continue', function () {
      const res = mockResponse();
      const next = sinon.spy();
      allowCrossDomain({method: 'POST'} as any, res, next);
      sinon.assert.calledWith(res.header, 'Access-Control-Allow-Origin', '*');
      sinon.assert.calledWith(res.header, 'Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS, DELETE');
      sinon.assert.calledWith(res.header, 'Access-Control-Allow-Headers', sinon.match(/Content-Type/));
      sinon.assert.calledOnce(next);
      sinon.assert.notCalled(res.sendStatus);
    });

    it('should answer a preflight request without calling the next handler', function () {
      const res = mockResponse();
      const next = sinon.spy();
      allowCrossDomain({method: 'OPTIONS'} as any, res, next);
      sinon.assert.calledOnceWithExactly(res.sendStatus, 200);
      sinon.assert.calledWith(res.header, 'Access-Control-Allow-Origin', '*');
      sinon.assert.notCalled(next);
    });
  });

  describe('defaultToJSONContentType', function () {
    it('should default a missing content type to JSON', function () {
      const req: any = {headers: {}};
      const next = sinon.spy();
      defaultToJSONContentType(req, {} as any, next);
      assert.equal(req.headers['content-type'], 'application/json; charset=utf-8');
      sinon.assert.calledOnce(next);
    });

    it('should keep an explicit content type', function () {
      const req: any = {headers: {'content-type': 'text/plain'}};
      const next = sinon.spy();
      defaultToJSONContentType(req, {} as any, next);
      assert.equal(req.headers['content-type'], 'text/plain');
      sinon.assert.calledOnce(next);
    });
  });

  describe('catchAllHandler', function () {
    let errorStub: sinon.SinonStub;

    beforeEach(function () {
      // keep the expected error out of the test output
      errorStub = sinon.stub(log, 'error');
    });

    afterEach(function () {
      errorStub.restore();
    });

    it('should respond with a W3C unknown error for an uncaught error', function () {
      const res = mockResponse();
      const next = sinon.spy();
      catchAllHandler(new Error('boom'), {} as any, res, next);
      sinon.assert.calledOnceWithExactly(res.status, 500);
      const {value} = res.json.firstCall.args[0];
      assert.equal(value.error, 'unknown error');
      assert.equal(value.message, 'boom');
      sinon.assert.notCalled(next);
    });

    it('should report a body that is not valid JSON as an invalid argument', function () {
      const res = mockResponse();
      const err = Object.assign(new Error('Unexpected token'), {type: 'entity.parse.failed'});
      catchAllHandler(err, {} as any, res, sinon.spy());
      sinon.assert.calledOnceWithExactly(res.status, 400);
      const {value} = res.json.firstCall.args[0];
      assert.equal(value.error, 'invalid argument');
      assert.match(value.message, /Unexpected token/);
    });

    it('should hand the error to express if the response has already started', function () {
      const res = mockResponse(true);
      const next = sinon.spy();
      const err = new Error('late');
      catchAllHandler(err, {} as any, res, next);
      sinon.assert.calledOnceWithExactly(next, err);
      sinon.assert.notCalled(res.status);
      sinon.assert.notCalled(res.json);
    });
  });

  describe('unknownMethodHandler', function () {
    it('should respond 405 with a W3C unknown method body', function () {
      const res = mockResponse();
      unknownMethodHandler('GET, POST')({method: 'DELETE', path: '/session'} as any, res, sinon.spy());
      sinon.assert.calledOnceWithExactly(res.status, 405);
      const {value} = res.json.firstCall.args[0];
      assert.equal(value.error, 'unknown method');
      assert.match(value.message, /did not match/);
      sinon.assert.notCalled(res.end);
    });

    it('should end HEAD with an empty body and the Allow header', function () {
      const res = mockResponse();
      unknownMethodHandler('GET, POST')({method: 'HEAD', path: '/session'} as any, res, sinon.spy());
      sinon.assert.calledOnceWithExactly(res.status, 405);
      sinon.assert.calledWithExactly(res.set, 'Allow', 'GET, POST');
      sinon.assert.calledWithExactly(res.set, 'Content-Type', 'application/json; charset=utf-8');
      sinon.assert.calledOnceWithExactly(res.end);
      sinon.assert.notCalled(res.json);
    });
  });

  describe('catch404Handler', function () {
    it('should respond 404 with a W3C unknown command body', function () {
      const res = mockResponse();
      catch404Handler({url: '/no/such/route'} as any, res);
      sinon.assert.calledOnceWithExactly(res.status, 404);
      const {value} = res.json.firstCall.args[0];
      assert.equal(value.error, 'unknown command');
      assert.match(value.message, /could not be found/);
    });
  });

  describe('parseJsonBody', function () {
    async function parse(req: any): Promise<unknown[]> {
      return await new Promise((resolve) => {
        parseJsonBody(req, mockResponse(), (...args: unknown[]) => resolve(args));
      });
    }

    it('should parse a JSON body without recording a parse error', {timeout: 5000}, async function () {
      const req = jsonRequest('{"capabilities":{}}');
      const [err] = await parse(req);
      assert.equal(err, undefined);
      assert.deepEqual(req.body, {capabilities: {}});
      assert.equal(jsonParseErrors.getInvalidArgument(req), undefined);
    });

    it('should remember a body that is not valid JSON and continue', {timeout: 5000}, async function () {
      const req = jsonRequest('{"capabilities":');
      assert.deepEqual(await parse(req), []);
      const err = jsonParseErrors.getInvalidArgument(req);
      assert.ok(err);
      assert.equal(err.error, 'invalid argument');
    });

    it('should pass other body errors on to the error handler', {timeout: 5000}, async function () {
      const req = jsonRequest('{}', {'content-encoding': 'unsupported'});
      const [err] = await parse(req);
      assert.ok(err instanceof Error);
      assert.equal((err as any).type, 'encoding.unsupported');
      assert.equal(jsonParseErrors.getInvalidArgument(req), undefined);
    });
  });
});
