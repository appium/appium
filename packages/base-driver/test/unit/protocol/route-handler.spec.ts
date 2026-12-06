import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {afterEach, describe, it} from 'node:test';

import type {Core, Driver, MethodMap} from '@appium/types';
import type {Express, Request, Response} from 'express';

import {
  errors,
  getProxyReq,
  handleIdempotency,
  jsonParseErrors,
  markResponseEnvelope,
  routeConfiguringFunction,
  withoutProxyReq,
} from '../../../lib/protocol/index.js';
import {driverShouldDoWdProxy, tryWdProxy} from '../../../lib/protocol/proxy.js';
import {deprecatedCommandsLogged} from '../../../lib/protocol/route-handler.js';

type RouteHandlerFn = (req: Request, res: Response) => void | Promise<void>;

interface RecordedApp {
  app: Express;
  routes: Map<string, RouteHandlerFn>;
  order: string[];
}

function createMockApp(): RecordedApp {
  const routes = new Map<string, RouteHandlerFn>();
  const order: string[] = [];
  const register =
    (method: string) =>
    (path: string, handler: RouteHandlerFn): void => {
      const key = `${method} ${path}`;
      order.push(key);
      routes.set(key, handler);
    };

  const app = {
    get: register('GET'),
    post: register('POST'),
    delete: register('DELETE'),
    put: register('PUT'),
    patch: register('PATCH'),
    head: register('HEAD'),
  } as unknown as Express;

  return {app, routes, order};
}

interface MockResponseState {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: unknown;
  sentString?: string;
  ended: boolean;
  writableFinished: boolean;
  destroyed: boolean;
  closed: boolean;
  socket: {writable: boolean; destroyed: boolean; write: (chunk: unknown) => boolean} | null;
  res: Response;
  done: Promise<void>;
}

function createMockRes(opts?: {disconnected?: boolean}): MockResponseState {
  const emitter = new EventEmitter();
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const state: MockResponseState = {
    statusCode: 200,
    headers: {},
    body: undefined,
    sentString: undefined,
    ended: false,
    writableFinished: false,
    destroyed: Boolean(opts?.disconnected),
    closed: Boolean(opts?.disconnected),
    socket: {
      writable: !opts?.disconnected,
      destroyed: Boolean(opts?.disconnected),
      write: () => true,
    },
    res: null as unknown as Response,
    done,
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
    get closed() {
      return state.closed;
    },
    set closed(v: boolean) {
      state.closed = v;
    },
    get socket() {
      return state.socket;
    },
    set socket(s: MockResponseState['socket']) {
      state.socket = s;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    set(key: string | Record<string, string>, value?: string) {
      if (typeof key === 'string' && value !== undefined) {
        state.headers[key.toLowerCase()] = value;
      } else if (typeof key === 'object') {
        for (const [k, v] of Object.entries(key)) {
          state.headers[k.toLowerCase()] = v;
        }
      }
      return res;
    },
    setHeader(key: string, value: string) {
      state.headers[key.toLowerCase()] = value;
      return res;
    },
    getHeaders() {
      return {...state.headers};
    },
    json(payload: unknown) {
      state.body = payload;
      state.writableFinished = true;
      state.ended = true;
      emitter.emit('finish');
      emitter.emit('close');
      resolveDone();
      return res;
    },
    send(payload: unknown) {
      if (typeof payload === 'string') {
        state.sentString = payload;
        try {
          state.body = JSON.parse(payload);
        } catch {
          state.body = payload;
        }
      } else {
        state.body = payload;
      }
      state.writableFinished = true;
      state.ended = true;
      emitter.emit('finish');
      emitter.emit('close');
      resolveDone();
      return res;
    },
    end() {
      state.writableFinished = true;
      state.ended = true;
      emitter.emit('finish');
      emitter.emit('close');
      resolveDone();
      return res;
    },
  });

  state.res = res as unknown as Response;
  return state;
}

function createMockReq(overrides: Partial<Request> = {}): Request {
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

interface MockDriverOpts {
  sessionExists?: (sessionId?: string) => boolean;
  executeCommand?: (cmd: string, ...args: any[]) => Promise<any>;
  proxyActive?: (sessionId?: string) => boolean;
  canProxy?: (sessionId?: string) => boolean;
  proxyRouteIsAvoided?: (sessionId: string, method: string, url: string, body?: any) => boolean;
  pluginsToHandleCmd?: (cmd: string, sessionId?: string) => any[];
}

function createMockDriver(opts: MockDriverOpts = {}) {
  const calls: Array<{cmd: string; args: any[]}> = [];
  const logMessages: Array<{level: string; args: any[]}> = [];
  const mockLog = {
    debug: (...args: any[]) => logMessages.push({level: 'debug', args}),
    info: (...args: any[]) => logMessages.push({level: 'info', args}),
    warn: (...args: any[]) => logMessages.push({level: 'warn', args}),
    error: (...args: any[]) => logMessages.push({level: 'error', args}),
  };

  const driver = {
    basePath: '',
    log: mockLog,
    sessionExists: opts.sessionExists ?? ((sessionId?: string) => sessionId === 'sid-1'),
    executeCommand: async (cmd: string, ...args: any[]) => {
      calls.push({cmd, args});
      if (opts.executeCommand) {
        return await opts.executeCommand(cmd, ...args);
      }
      return undefined;
    },
    proxyActive: opts.proxyActive ?? (() => false),
    canProxy: opts.canProxy ?? (() => false),
    proxyRouteIsAvoided: opts.proxyRouteIsAvoided ?? (() => false),
    ...(opts.pluginsToHandleCmd ? {pluginsToHandleCmd: opts.pluginsToHandleCmd} : {}),
  } as unknown as Core<any> & Driver<any>;

  return {driver, calls, logMessages};
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('protocol/route-handler', function () {
  afterEach(function () {
    deprecatedCommandsLogged.clear();
  });

  describe('routeConfiguringFunction', function () {
    it('should throw when driver omits sessionExists', function () {
      assert.throws(
        () => routeConfiguringFunction({executeCommand: async () => {}} as any),
        /Drivers must implement `sessionExists` property/,
      );
    });

    it('should throw when driver omits executeCommand and execute', function () {
      assert.throws(
        () => routeConfiguringFunction({sessionExists: () => true} as any),
        /Drivers must implement `executeCommand` or `execute` method/,
      );
    });

    it('should store basePath on the driver and register default plus extraMethodMap routes', async function () {
      const {driver, calls} = createMockDriver({
        executeCommand: async () => 'custom-ok',
      });
      const {app, routes} = createMockApp();
      const extraMethodMap = {
        '/custom/ping': {
          GET: {command: 'customPing'},
        },
      } as unknown as MethodMap<any>;

      const configure = routeConfiguringFunction(driver);
      configure(app, {basePath: '/wd/hub', extraMethodMap});

      assert.equal(driver.basePath, '/wd/hub');
      assert.ok(routes.has('GET /wd/hub/status'));
      assert.ok(routes.has('POST /wd/hub/session'));
      assert.ok(routes.has('GET /wd/hub/custom/ping'));

      const resState = createMockRes();
      routes.get('GET /wd/hub/custom/ping')!(
        createMockReq({path: '/wd/hub/custom/ping', params: {sessionId: 'sid-1'}}),
        resState.res,
      );
      await resState.done;

      assert.equal(resState.statusCode, 200);
      assert.deepEqual(resState.body, {value: 'custom-ok'});
      assert.equal(calls.length, 1);
      assert.equal(calls[0].cmd, 'customPing');
    });

    it('should auto-register a 405 HEAD handler for GET routes without HEAD and keep explicit HEAD first', async function () {
      const {driver} = createMockDriver({
        executeCommand: async (cmd) => `ran:${cmd}`,
      });
      const {app, routes, order} = createMockApp();
      const extraMethodMap = {
        '/only-get': {
          GET: {command: 'onlyGet'},
          POST: {command: 'onlyPost'},
        },
        '/explicit-head': {
          GET: {command: 'getResource'},
          HEAD: {command: 'headResource'},
        },
      } as unknown as MethodMap<any>;

      routeConfiguringFunction(driver)(app, {extraMethodMap});

      const autoHeadRes = createMockRes();
      routes.get('HEAD /only-get')!(createMockReq({method: 'HEAD', path: '/only-get'}), autoHeadRes.res);
      await autoHeadRes.done;
      assert.equal(autoHeadRes.statusCode, 405);
      assert.equal(autoHeadRes.headers.allow, 'GET, POST');
      assert.equal(autoHeadRes.headers['content-type'], 'application/json; charset=utf-8');

      assert.ok(order.indexOf('HEAD /explicit-head') < order.indexOf('GET /explicit-head'));
      const explicitHeadRes = createMockRes();
      routes.get('HEAD /explicit-head')!(
        createMockReq({method: 'HEAD', path: '/explicit-head', params: {sessionId: 'sid-1'}}),
        explicitHeadRes.res,
      );
      await explicitHeadRes.done;
      assert.equal(explicitHeadRes.statusCode, 200);
      assert.deepEqual(explicitHeadRes.body, {value: 'ran:headResource'});
    });
  });

  describe('request validation, deprecation, and execution', function () {
    it('should reject session commands with 404 when session does not exist even if JSON parse failed', async function () {
      const {driver} = createMockDriver({sessionExists: () => false});
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const req = createMockReq({
        method: 'POST',
        path: '/session/missing/element',
        params: {sessionId: 'missing'},
        body: {},
      });
      jsonParseErrors.remember(req, new SyntaxError('Unexpected token'));

      const resState = createMockRes();
      routes.get('POST /session/:sessionId/element')!(req, resState.res);
      await resState.done;

      assert.equal(resState.statusCode, 404);
      assert.equal((resState.body as any).value.error, 'invalid session id');
    });

    it('should return 400 invalid argument when jsonParseErrors recorded a parse failure on a valid session', async function () {
      const {driver} = createMockDriver();
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const req = createMockReq({
        method: 'POST',
        path: '/session/sid-1/element',
        params: {sessionId: 'sid-1'},
        body: {},
      });
      jsonParseErrors.remember(req, new SyntaxError('Bad JSON payload'));

      const resState = createMockRes();
      routes.get('POST /session/:sessionId/element')!(req, resState.res);
      await resState.done;

      assert.equal(resState.statusCode, 400);
      assert.equal((resState.body as any).value.error, 'invalid argument');
      assert.match((resState.body as any).value.message, /Bad JSON payload/);
    });

    it('should reject POST bodies that are omitted (Content-Length: 0) or not plain objects unless wrap is enabled', async function () {
      const {driver, calls} = createMockDriver({
        executeCommand: async (_cmd, ...args) => args,
      });
      const {app, routes} = createMockApp();
      const extraMethodMap = {
        '/session/:sessionId/wrapped': {
          POST: {
            command: 'wrappedCmd',
            payloadParams: {wrap: 'items', required: ['items']},
          },
        },
      } as unknown as MethodMap<any>;
      routeConfiguringFunction(driver)(app, {extraMethodMap});

      const zeroLenRes = createMockRes();
      routes.get('POST /session/:sessionId/url')!(
        createMockReq({
          method: 'POST',
          params: {sessionId: 'sid-1'},
          headers: {'content-length': ['0'] as unknown as string},
          body: {},
        }),
        zeroLenRes.res,
      );
      await zeroLenRes.done;
      assert.equal(zeroLenRes.statusCode, 400);
      assert.match((zeroLenRes.body as any).value.message, /HTTP request body must be a JSON object/);

      const arrayBodyRes = createMockRes();
      routes.get('POST /session/:sessionId/url')!(
        createMockReq({
          method: 'POST',
          params: {sessionId: 'sid-1'},
          body: ['not-an-object'],
        }),
        arrayBodyRes.res,
      );
      await arrayBodyRes.done;
      assert.equal(arrayBodyRes.statusCode, 400);
      assert.match((arrayBodyRes.body as any).value.message, /HTTP request body must be a JSON object/);

      const wrappedRes = createMockRes();
      routes.get('POST /session/:sessionId/wrapped')!(
        createMockReq({
          method: 'POST',
          params: {sessionId: 'sid-1'},
          body: ['a', 'b'],
        }),
        wrappedRes.res,
      );
      await wrappedRes.done;
      assert.equal(wrappedRes.statusCode, 200);
      assert.deepEqual(wrappedRes.body, {value: [['a', 'b'], 'sid-1']});
      assert.equal(calls.length, 1);
    });

    it('should return 405 NotImplementedError for routes with no command defined', async function () {
      const {driver} = createMockDriver();
      const {app, routes} = createMockApp();
      const extraMethodMap = {
        '/unimplemented': {
          GET: {},
        },
      } as unknown as MethodMap<any>;
      routeConfiguringFunction(driver)(app, {extraMethodMap});

      const resState = createMockRes();
      routes.get('GET /unimplemented')!(createMockReq({method: 'GET', path: '/unimplemented'}), resState.res);
      await resState.done;

      assert.equal(resState.statusCode, 405);
      assert.equal((resState.body as any).value.error, 'unknown method');
    });

    it('should log a deprecation warning only once per deprecated command', async function () {
      const {driver, logMessages} = createMockDriver({
        executeCommand: async () => 'ok',
      });
      const {app, routes} = createMockApp();
      const extraMethodMap = {
        '/legacy/endpoint': {
          GET: {command: 'legacyCmd', deprecated: true},
        },
      } as unknown as MethodMap<any>;
      routeConfiguringFunction(driver)(app, {extraMethodMap});

      for (let i = 0; i < 2; i++) {
        const resState = createMockRes();
        routes.get('GET /legacy/endpoint')!(
          createMockReq({method: 'GET', path: '/legacy/endpoint', params: {sessionId: 'sid-1'}}),
          resState.res,
        );
        await resState.done;
        assert.equal(resState.statusCode, 200);
      }

      const warns = logMessages.filter((m) => m.level === 'warn');
      assert.equal(warns.length, 1);
      assert.match(String(warns[0].args[0]), /deprecated/);
      assert.ok(deprecatedCommandsLogged.has('legacyCmd'));
    });

    it('should unwrap marked protocol envelopes, preserve protocol command data, and normalize thrown values', async function () {
      const {driver, logMessages} = createMockDriver({
        executeCommand: async (cmd) => {
          switch (cmd) {
            case 'markedValue':
              return markResponseEnvelope({value: {ok: true}});
            case 'markedError':
              return markResponseEnvelope({error: new errors.NoSuchElementError('missing el')});
            case 'protocolData':
              return {protocol: 'W3C', value: {error: 'not-an-error'}};
            case 'embeddedW3cError':
              return {value: {error: 'no such element', message: 'cannot find'}};
            case 'proxyErr':
              throw new errors.ProxyRequestError(
                'proxy fail',
                {
                  value: {error: 'stale element reference', message: 'stale'},
                },
                404,
              );
            case 'duckErr':
              throw {message: 'duck error', stack: 'duck stack'};
            case 'nonErr':
              throw 'raw-string-error';
            default:
              return undefined;
          }
        },
      });
      const {app, routes} = createMockApp();
      const extraMethodMap = {
        '/marked-value': {GET: {command: 'markedValue'}},
        '/marked-error': {GET: {command: 'markedError'}},
        '/protocol-data': {GET: {command: 'protocolData'}},
        '/embedded-err': {GET: {command: 'embeddedW3cError'}},
        '/proxy-err': {GET: {command: 'proxyErr'}},
        '/duck-err': {GET: {command: 'duckErr'}},
        '/non-err': {GET: {command: 'nonErr'}},
      } as unknown as MethodMap<any>;
      routeConfiguringFunction(driver)(app, {extraMethodMap});

      const invoke = async (path: string) => {
        const resState = createMockRes();
        routes.get(`GET ${path}`)!(createMockReq({method: 'GET', path, params: {sessionId: 'sid-1'}}), resState.res);
        await resState.done;
        return resState;
      };

      const r1 = await invoke('/marked-value');
      assert.equal(r1.statusCode, 200);
      assert.deepEqual(r1.body, {value: {ok: true}});

      const r2 = await invoke('/marked-error');
      assert.equal(r2.statusCode, 404);
      assert.equal((r2.body as any).value.error, 'no such element');

      const r3 = await invoke('/protocol-data');
      assert.equal(r3.statusCode, 200);
      assert.deepEqual(r3.body, {value: {protocol: 'W3C', value: {error: 'not-an-error'}}});

      const r4 = await invoke('/embedded-err');
      assert.equal(r4.statusCode, 404);
      assert.equal((r4.body as any).value.error, 'no such element');

      const r5 = await invoke('/proxy-err');
      assert.equal(r5.statusCode, 404);
      assert.equal((r5.body as any).value.error, 'stale element reference');

      const r6 = await invoke('/duck-err');
      assert.equal(r6.statusCode, 500);
      assert.match((r6.body as any).value.message, /duck error/);

      const r7 = await invoke('/non-err');
      assert.equal(r7.statusCode, 500);
      assert.match((r7.body as any).value.message, /unknown error/i);
      assert.ok(
        logMessages.some((m) => m.level === 'warn' && String(m.args[0]).includes('valid instance of the Error')),
      );
    });

    it('should unpack createSession responses and force deleteSession responses to null', async function () {
      const {driver} = createMockDriver({
        executeCommand: async (cmd) => {
          if (cmd === 'createSession') {
            return ['new-sid-42', {platformName: 'Android'}];
          }
          if (cmd === 'deleteSession') {
            return {ignored: true};
          }
          return null;
        },
      });
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const createRes = createMockRes();
      routes.get('POST /session')!(
        createMockReq({
          method: 'POST',
          path: '/session',
          body: {capabilities: {alwaysMatch: {platformName: 'Android'}}},
        }),
        createRes.res,
      );
      await createRes.done;

      assert.equal(createRes.statusCode, 200);
      assert.deepEqual(createRes.body, {
        value: {
          sessionId: 'new-sid-42',
          capabilities: {platformName: 'Android'},
        },
      });

      const deleteRes = createMockRes();
      routes.get('DELETE /session/:sessionId')!(
        createMockReq({
          method: 'DELETE',
          path: '/session/sid-1',
          params: {sessionId: 'sid-1'},
        }),
        deleteRes.res,
      );
      await deleteRes.done;

      assert.equal(deleteRes.statusCode, 200);
      assert.deepEqual(deleteRes.body, {value: null});
    });

    it('should delete an abandoned session when the client disconnects before createSession finishes', async function () {
      let releaseCreate!: () => void;
      const {driver, calls, logMessages} = createMockDriver({
        executeCommand: async (cmd) => {
          if (cmd === 'createSession') {
            await new Promise<void>((resolve) => {
              releaseCreate = resolve;
            });
            return ['abandoned-sid', {platformName: 'iOS'}];
          }
          if (cmd === 'deleteSession') {
            return {error: new Error('cleanup warning')};
          }
          return null;
        },
      });
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const createRes = createMockRes();
      routes.get('POST /session')!(
        createMockReq({
          method: 'POST',
          path: '/session',
          body: {capabilities: {}},
        }),
        createRes.res,
      );
      await flushMicrotasks();

      // Simulate client disconnect before createSession resolves
      createRes.destroyed = true;
      createRes.closed = true;
      if (createRes.socket) {
        createRes.socket.writable = false;
        createRes.socket.destroyed = true;
      }
      (createRes.res as unknown as EventEmitter).emit('close');

      releaseCreate();
      await flushMicrotasks(20);

      assert.deepEqual(
        calls.map((c) => [c.cmd, c.args[0]]),
        [
          ['createSession', {}],
          ['deleteSession', 'abandoned-sid'],
        ],
      );
      assert.ok(logMessages.some((m) => m.level === 'warn' && String(m.args[0]).includes('cleanup warning')));
    });

    it('should delete an idempotent createSession when all waiting clients disconnect before completion', async function () {
      let releaseCreate!: () => void;
      const {driver, calls} = createMockDriver({
        executeCommand: async (cmd) => {
          if (cmd === 'createSession') {
            await new Promise<void>((resolve) => {
              releaseCreate = resolve;
            });
            return ['idem-abandoned-sid', {platformName: 'Android'}];
          }
          if (cmd === 'deleteSession') {
            throw new Error('delete threw');
          }
          return null;
        },
      });
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const req = createMockReq({
        method: 'POST',
        path: '/session',
        headers: {'x-idempotency-key': 'route-handler-abandoned-key-1'},
        body: {capabilities: {}},
      });
      const resState = createMockRes();
      let calledNext = false;
      await handleIdempotency(req, resState.res, () => {
        calledNext = true;
        routes.get('POST /session')!(req, resState.res);
      });
      assert.equal(calledNext, true);
      await flushMicrotasks();

      resState.destroyed = true;
      if (resState.socket) {
        resState.socket.writable = false;
      }
      (resState.res as unknown as EventEmitter).emit('close');

      releaseCreate();
      await flushMicrotasks(20);

      assert.equal(calls.length, 2);
      assert.equal(calls[1].cmd, 'deleteSession');
      assert.equal(calls[1].args[0], 'idem-abandoned-sid');
    });
  });

  describe('proxy dispatch and proxy-context', function () {
    it('should return false from driverShouldDoWdProxy for inactive proxy, deleteSession, or avoided routes', function () {
      const inactive = createMockDriver({proxyActive: () => false}).driver;
      assert.equal(driverShouldDoWdProxy(inactive, createMockReq({params: {sessionId: 'sid-1'}}), 'getUrl'), false);

      const active = createMockDriver({
        proxyActive: () => true,
        proxyRouteIsAvoided: (_sid, method, url) => method === 'GET' && url === '/avoid-me',
      }).driver;
      assert.equal(
        driverShouldDoWdProxy(active, createMockReq({params: {sessionId: 'sid-1'}}), 'deleteSession'),
        false,
      );
      assert.equal(
        driverShouldDoWdProxy(
          active,
          createMockReq({method: 'GET', originalUrl: '/avoid-me', params: {sessionId: 'sid-1'}}),
          'getUrl',
        ),
        false,
      );
      assert.equal(
        driverShouldDoWdProxy(
          active,
          createMockReq({method: 'GET', originalUrl: '/session/sid-1/url', params: {sessionId: 'sid-1'}}),
          'getUrl',
        ),
        true,
      );
    });

    it('should proxy directly when active and no plugins handle the command, and surface proxy errors', async function () {
      const {driver, calls} = createMockDriver({
        proxyActive: () => true,
        canProxy: () => true,
        executeCommand: async (cmd, _req, res) => {
          if (cmd === 'proxyReqRes') {
            (res as Response).status(200).json({value: 'proxied'});
          }
        },
      });
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const resState = createMockRes();
      routes.get('GET /session/:sessionId/title')!(
        createMockReq({method: 'GET', originalUrl: '/session/sid-1/title', params: {sessionId: 'sid-1'}}),
        resState.res,
      );
      await resState.done;
      assert.deepEqual(resState.body, {value: 'proxied'});
      assert.equal(calls[0].cmd, 'proxyReqRes');

      const unableDriver = createMockDriver({proxyActive: () => true, canProxy: () => false}).driver;
      await assert.rejects(
        tryWdProxy(
          unableDriver,
          createMockReq({params: {sessionId: 'sid-1'}}),
          createMockRes().res,
          {command: 'title'},
          true,
          'sid-1',
        ),
        /driver is unable to proxy/,
      );

      const throwingDriver = createMockDriver({
        proxyActive: () => true,
        canProxy: () => true,
        executeCommand: async () => {
          throw new Error('upstream reset');
        },
      }).driver;
      await assert.rejects(
        tryWdProxy(
          throwingDriver,
          createMockReq({params: {sessionId: 'sid-1'}}),
          createMockRes().res,
          {command: 'title'},
          true,
          'sid-1',
        ),
        /Could not proxy\. Proxy error: upstream reset/,
      );
    });

    it('should defer to plugin-override with proxy request context and skip local payload validation', async function () {
      let seenReq: Request | undefined;
      let nestedReq: Request | undefined;
      const incomingReq = createMockReq({
        method: 'POST',
        originalUrl: '/session/sid-1/element',
        params: {sessionId: 'sid-1'},
        // Intentionally missing required `using`/`value` to verify proxy-override skips local checkParams
        body: {customPluginField: 123},
      });

      const {driver} = createMockDriver({
        proxyActive: () => true,
        canProxy: () => true,
        pluginsToHandleCmd: () => [{name: 'mock-plugin'}],
        executeCommand: async () => {
          seenReq = getProxyReq();
          nestedReq = await withoutProxyReq(async () => getProxyReq());
          return {handledByPlugin: true};
        },
      });
      const {app, routes} = createMockApp();
      routeConfiguringFunction(driver)(app);

      const resState = createMockRes();
      routes.get('POST /session/:sessionId/element')!(incomingReq, resState.res);
      await resState.done;

      assert.equal(resState.statusCode, 200);
      assert.deepEqual(resState.body, {value: {handledByPlugin: true}});
      assert.equal(seenReq, incomingReq);
      assert.equal(nestedReq, undefined);
      assert.equal(getProxyReq(), undefined);
    });
  });
});
