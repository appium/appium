import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it, beforeEach, afterEach, before, after, mock} from 'node:test';

import {BaseDriver, getResponseForW3CError, routeConfiguringFunction, runWithProxyReq} from '@appium/base-driver';
import {BasePlugin} from '@appium/base-plugin';
import {getTestPort, httpPost, TEST_HOST} from '@appium/driver-test-support';
import {FakeDriver} from '@appium/fake-driver';
import {server} from '@appium/http-server';
import type {Capabilities, Constraints, DriverClass, NSCapabilities, W3CCapabilities} from '@appium/types';
import type {SinonMock, SinonSandbox, SinonStubbedMember} from 'sinon';
import {createSandbox, stub} from 'sinon';
import {WebSocket, WebSocketServer} from 'ws';

import type * as AppiumModule from '../../lib/appium.js';
import {CORS_FEATURE, PLUGIN_TYPE, SESSION_DISCOVERY_FEATURE} from '../../lib/constants.js';
import {DriverConfig} from '../../lib/extension/driver-config.js';
import {Manifest} from '../../lib/extension/manifest/manifest.js';
import * as buildInfoModule from '../../lib/helpers/build.js';
import {insertAppiumPrefixes, removeAppiumPrefixes} from '../../lib/helpers/capability.js';
import {finalizeSchema, registerSchema, resetSchema} from '../../lib/schema/schema.js';
import {BASE_CAPS, W3C_CAPS, W3C_PREFIXED_CAPS} from '../helpers.js';

interface MockConfigShape {
  getBuildInfo: SinonStubbedMember<() => {version: string}>;
  updateBuildInfo: SinonStubbedMember<() => Promise<void>>;
  APPIUM_VER: string;
}

const SESSION_ID = '1';
const SESSION_DISCOVERY_ENABLED = {allowInsecure: [`*:${SESSION_DISCOVERY_FEATURE}`]};

/**
 * Fills the umbrella driver's plugin map without replacing the readonly `pluginClasses` reference.
 */
function setPluginClassesForTest(appium: {pluginClasses: Map<any, string>}, classes: Map<any, string>): void {
  appium.pluginClasses.clear();
  for (const [cls, name] of classes) {
    appium.pluginClasses.set(cls, name);
  }
}

describe('AppiumDriver', function () {
  let sandbox: SinonSandbox;
  let AppiumDriver: typeof AppiumModule.AppiumDriver;
  let MockConfig: MockConfigShape;
  let importCounter = 0;

  // `MockConfig`'s stub functions are created once (stable identity for `mock.module`, which
  // throws if re-registered) and reconfigured per test via sinon; `AppiumDriver` is
  // re-imported fresh (cache-busted) every test to reset its own per-class state.
  before(function () {
    MockConfig = {
      getBuildInfo: undefined as unknown as MockConfigShape['getBuildInfo'],
      updateBuildInfo: undefined as unknown as MockConfigShape['updateBuildInfo'],
      APPIUM_VER: '2.0',
    };
    MockConfig.getBuildInfo = stub().callsFake(() => ({
      version: MockConfig.APPIUM_VER,
    })) as MockConfigShape['getBuildInfo'];
    MockConfig.updateBuildInfo = stub().resolves() as MockConfigShape['updateBuildInfo'];
    mock.module('../../lib/helpers/build.js', {
      namedExports: {
        ...buildInfoModule,
        getBuildInfo: MockConfig.getBuildInfo,
        updateBuildInfo: MockConfig.updateBuildInfo,
        APPIUM_VER: MockConfig.APPIUM_VER,
      },
    });
  });

  after(function () {
    mock.reset();
  });

  beforeEach(async function () {
    sandbox = createSandbox();
    resetSchema();
    await finalizeSchema();

    MockConfig.getBuildInfo.resetHistory();
    MockConfig.getBuildInfo.resetBehavior();
    MockConfig.getBuildInfo.callsFake(() => ({version: MockConfig.APPIUM_VER}));
    MockConfig.updateBuildInfo.resetHistory();
    MockConfig.updateBuildInfo.resetBehavior();
    MockConfig.updateBuildInfo.resolves();

    const mod = await import(`../../lib/appium.js?t=${importCounter++}`);
    ({AppiumDriver} = mod);
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('constructor', function () {
    it('should not emit an uncaught rejection if updateBuildInfo() fails', async function () {
      const err = new Error('oops');
      // this test is wacky because we do not await the call to `updateBuildInfo()` within
      // the constructor. in that case, we won't actually know _when_ the promise is resolved or rejected.
      // the following is the workaround
      const promise = new Promise<void>((resolve) => {
        MockConfig.updateBuildInfo.callsFake(() => {
          resolve();
          return Promise.reject(err);
        });
      });

      const ad = new AppiumDriver({} as any);
      // triggers the `log` getter to set `_log`
      ad.log;
      // now we can stub `_log`, since it exists
      const debugStrub = sandbox.stub((ad as any)._log, 'debug');
      // finally, wait for `updateBuildInfo()` to finish up
      await promise;
      assert.strictEqual(debugStrub.calledOnce, true);
    });
  });

  describe('instance method', function () {
    let fakeDriver: FakeDriver;

    function getDriverAndFakeDriver(
      appiumArgs: any = {},
      DriverClass: typeof FakeDriver = FakeDriver,
    ): [InstanceType<typeof AppiumModule.AppiumDriver>, SinonMock] {
      const appium = new AppiumDriver(appiumArgs);
      fakeDriver = new DriverClass();
      const mockFakeDriver = sandbox.mock(fakeDriver);
      const mockedDriverReturnerClass = function Driver() {
        return fakeDriver;
      };

      // stub does not satisfy DriverConfig typing
      (appium as any).driverConfig = {
        findMatchingDriver: sandbox.stub().returns({
          driver: mockedDriverReturnerClass,
          version: '1.2.3',
          driverName: 'fake',
        }),
      };

      return [appium, mockFakeDriver];
    }
    describe('configureGlobalFeatures', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;

      function createDriver(cliArgs: any) {
        appium = new AppiumDriver(cliArgs);
        appium.configureGlobalFeatures();
      }
      it('should not allow insecure features by default', function () {
        createDriver({} as any);
        assert.strictEqual(appium.allowInsecure.length, 0);
        assert.strictEqual(appium.denyInsecure.length, 0);
        assert.strictEqual(appium.relaxedSecurityEnabled, false);
      });
      it('should allow insecure features', function () {
        createDriver({allowInsecure: ['foo:bar']} as any);
        assert.deepStrictEqual(appium.allowInsecure, ['foo:bar']);
      });
      it('should deny insecure features', function () {
        createDriver({denyInsecure: ['foo:baz']} as any);
        assert.deepStrictEqual(appium.denyInsecure, ['foo:baz']);
      });
      it('should allow relaxed security', function () {
        createDriver({relaxedSecurityEnabled: true} as any);
        assert.strictEqual(appium.relaxedSecurityEnabled, true);
      });
      it('should ignore allowed features in combination with relaxed security', function () {
        createDriver({
          allowInsecure: ['foo:bar'],
          relaxedSecurityEnabled: true,
        } as any);
        assert.strictEqual(appium.allowInsecure.length, 0);
        assert.strictEqual(appium.relaxedSecurityEnabled, true);
      });
      it('should not enable cors by default', function () {
        createDriver({} as any);
        assert.strictEqual(appium.isFeatureEnabled(CORS_FEATURE), false);
      });
      it('should enable cors via allow-insecure=*:cors', function () {
        createDriver({allowInsecure: [`*:${CORS_FEATURE}`]} as any);
        assert.strictEqual(appium.isFeatureEnabled(CORS_FEATURE), true);
      });
      it('should enable cors via relaxed security', function () {
        createDriver({relaxedSecurityEnabled: true} as any);
        assert.strictEqual(appium.isFeatureEnabled(CORS_FEATURE), true);
      });
      it('should deny cors via deny-insecure=*:cors even with relaxed security', function () {
        createDriver({relaxedSecurityEnabled: true, denyInsecure: [`*:${CORS_FEATURE}`]} as any);
        assert.strictEqual(appium.isFeatureEnabled(CORS_FEATURE), false);
      });
    });
    describe('createSession', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      beforeEach(function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver(SESSION_DISCOVERY_ENABLED);
      });
      afterEach(async function () {
        mockFakeDriver.restore();
        await appium.deleteSession(SESSION_ID);
      });

      for (const caps of [
        {
          alwaysMatch: {platformName: 'Fake'},
          firstMatch: [
            {'appium:automationName': 42, 'appium:settings': {rejected: true}},
            {'appium:automationName': 'Fake', 'appium:settings': {selected: true}},
          ],
        },
        {
          alwaysMatch: {platformName: 'Fake'},
          firstMatch: [{'appium:automationName': 'Fake'}, {platformName: 'Fake'}],
        },
      ]) {
        it(`should reject invalid candidates before selecting a driver: ${JSON.stringify(caps)}`, async function () {
          mockFakeDriver.expects('createSession').never();
          const {error} = await appium.createSession(caps as any);
          assert.ok(error);
          const [status, body] = getResponseForW3CError(error);
          assert.equal(status, 400);
          assert.equal(body.value.error, 'invalid argument');
          mockFakeDriver.verify();
        });
      }

      for (const caps of [{alwaysMatch: []}, {firstMatch: []}, {firstMatch: [null]}]) {
        it(`should reject malformed capabilities before selecting a driver: ${JSON.stringify(caps)}`, async function () {
          mockFakeDriver.expects('createSession').never();
          await assert.rejects(appium.createSession(caps as any), (error) => {
            const [status, body] = getResponseForW3CError(error);
            assert.equal(status, 400);
            assert.equal(body.value.error, 'invalid argument');
            return true;
          });
          mockFakeDriver.verify();
        });
      }

      it('exposes selected settings before startup without changing the later update', async function () {
        fakeDriver.setProtocolW3C();
        fakeDriver.sessionId = SESSION_ID;
        let snapshot: typeof fakeDriver.initialSettings;
        sandbox.stub(fakeDriver, 'createSession').callsFake(async () => {
          snapshot = fakeDriver.initialSettings;
          return [SESSION_ID, {...BASE_CAPS}] as any;
        });
        const update = sandbox.stub(fakeDriver, 'updateSettings').resolves();
        const {error} = await appium.createSession({
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings[filter]': 'sheet'},
          firstMatch: [{'appium:settings': {nested: {value: 1}}}, {'appium:settings': {unused: true}}],
        } as any);
        assert.equal(error, undefined);
        assert.ok(snapshot);
        assert.deepEqual(snapshot, {filter: 'sheet', nested: {value: 1}});
        assert.ok(Object.isFrozen(snapshot));
        assert.ok(Object.isFrozen(snapshot.nested));
        assert.notEqual(snapshot.nested, update.firstCall.args[0].nested);
        assert.ok(!Object.isFrozen(update.firstCall.args[0].nested));
        assert.ok(update.calledOnceWithExactly({filter: 'sheet', nested: {value: 1}}));
      });

      it('leaves initialSettings unset and skips the update when no settings are supplied', async function () {
        fakeDriver.setProtocolW3C();
        fakeDriver.sessionId = SESSION_ID;
        sandbox.stub(fakeDriver, 'createSession').callsFake(async () => {
          assert.equal(fakeDriver.initialSettings, undefined);
          return [SESSION_ID, {...BASE_CAPS}] as any;
        });
        const update = sandbox.stub(fakeDriver, 'updateSettings').resolves();
        const {error} = await appium.createSession(W3C_CAPS);
        assert.equal(error, undefined);
        assert.ok(update.notCalled);
      });

      it('propagates startup failure without registering a session or applying settings', async function () {
        const failure = new Error('Invalid startup setting');
        sandbox.stub(fakeDriver, 'createSession').rejects(failure);
        const update = sandbox.stub(fakeDriver, 'updateSettings').resolves();
        const {error} = await appium.createSession({
          ...W3C_CAPS,
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings': {filter: 42}},
        } as any);
        assert.equal(error, failure);
        assert.ok(update.notCalled);
        assert.deepEqual(Object.keys(appium.sessions), []);
      });

      it('should start the idle timeout after applying initial settings', async function () {
        const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        fakeDriver.setProtocolW3C();
        fakeDriver.sessionId = SESSION_ID;
        fakeDriver.newCommandTimeoutMs = 1000;
        sandbox.stub(fakeDriver, 'onIpcInit').resolves();
        mockFakeDriver
          .expects('createSession')
          .once()
          .returns([SESSION_ID, {...BASE_CAPS}]);
        sandbox.stub(fakeDriver, 'updateSettings').callsFake(async () => {
          await clock.tickAsync(2000);
        });

        const {value, error} = await appium.createSession({
          ...W3C_CAPS,
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings': {initial: true}},
        } as any);

        assert.equal(error, undefined);
        assert.equal(value?.[0], SESSION_ID);
        assert.equal(appium.sessions[SESSION_ID], fakeDriver);
        await clock.tickAsync(999);
        assert.equal(appium.sessions[SESSION_ID], fakeDriver);
        await clock.tickAsync(1);
        assert.equal(appium.sessions[SESSION_ID], undefined);
        mockFakeDriver.verify();
      });

      for (const cleanupFails of [false, true]) {
        it(`should roll back failed initial settings even when cleanup fails=${cleanupFails}`, async function () {
          const originalError = new Error('unsupported initial setting');
          fakeDriver.setProtocolW3C();
          fakeDriver.sessionId = SESSION_ID;
          mockFakeDriver
            .expects('createSession')
            .once()
            .returns([SESSION_ID, {...BASE_CAPS}]);
          sandbox.stub(fakeDriver, 'updateSettings').rejects(originalError);
          const deleteSession = cleanupFails
            ? sandbox.stub(fakeDriver, 'deleteSession').rejects(new Error('cleanup failed'))
            : sandbox.spy(fakeDriver, 'deleteSession');
          const result = await appium.createSession({
            ...W3C_CAPS,
            alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings': {invalid: true}},
          } as any);
          assert.equal(result.error, originalError);
          assert.equal(deleteSession.calledOnceWithExactly(SESSION_ID), true);
          assert.equal(fakeDriver.noCommandTimer, null);
          assert.deepEqual(Object.keys(appium.sessions), []);
          assert.deepEqual(Object.keys(appium.sessionIpcs), []);
          assert.deepEqual(Object.keys(appium.sessionPlugins), []);
          if (!cleanupFails) {
            assert.equal(fakeDriver.sessionId, null);
          }
          mockFakeDriver.verify();
        });
      }

      const initialSettingsCases = [
        {
          name: 'only the selected firstMatch candidate',
          caps: {
            alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings': {shared: true, choice: 'always'}},
            firstMatch: [
              {'appium:settings': {choice: 'first'}},
              {'appium:settings': {choice: 'last', unselected: true}},
            ],
          },
          expected: {shared: true, choice: 'first'},
        },
        {
          name: 'settings inside appium:options with nested values taking precedence',
          caps: {
            alwaysMatch: {
              ...W3C_CAPS.alwaysMatch,
              'appium:settings': {choice: 'outer'},
              'appium:options': {settings: {choice: 'nested'}, 'settings[flag]': true},
            },
          },
          expected: {choice: 'nested', flag: true},
        },
        {
          name: 'settings inside firstMatch appium:options',
          caps: {
            alwaysMatch: W3C_CAPS.alwaysMatch,
            firstMatch: [{'appium:options': {settings: {choice: 'nested'}}}],
          },
          expected: {choice: 'nested'},
        },
        {
          name: 'default settings without overwriting requested settings',
          defaults: {'appium:options': {settings: {defaultOnly: true, choice: 'default'}}},
          caps: {alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:settings[choice]': 'requested'}},
          expected: {defaultOnly: true, choice: 'requested'},
        },
      ];
      for (const {name, caps, defaults, expected} of initialSettingsCases) {
        it(`should apply ${name}`, async function () {
          const originalCaps = structuredClone(caps);
          appium.args.defaultCapabilities = defaults;
          fakeDriver.setProtocolW3C();
          fakeDriver.sessionId = SESSION_ID;
          const create = sandbox.stub(fakeDriver, 'createSession').resolves([SESSION_ID, {...BASE_CAPS}] as any);
          const update = sandbox.stub(fakeDriver, 'updateSettings').resolves();

          const {error} = await appium.createSession(caps as any);

          assert.equal(error, undefined);
          assert.equal(update.calledOnceWithExactly(expected), true);
          const forwarded = create.firstCall.args[0];
          assert.ok(forwarded);
          assert.equal(
            Object.keys(forwarded.alwaysMatch ?? {}).some((key) => key.includes('settings')),
            false,
          );
          assert.deepEqual(caps, originalCaps);
        });
      }

      for (const address of ['::1', '2001:db8::1', '127.0.0.1', 'localhost']) {
        for (const secure of [false, true]) {
          it(`should return a valid BiDi URL for ${address} with TLS=${secure}`, async function () {
            appium.args.address = address;
            appium.args.port = 4723;
            appium.basePath = '/wd/hub';
            appium.server = {isSecure: () => secure} as any;
            mockFakeDriver
              .expects('createSession')
              .once()
              .returns([SESSION_ID, {...BASE_CAPS, webSocketUrl: true}]);
            const {value, error} = await appium.createSession(W3C_CAPS);
            assert.equal(error, undefined);
            const url = new URL(String(value![1].webSocketUrl));
            assert.equal(url.protocol, secure ? 'wss:' : 'ws:');
            assert.equal(url.hostname, address.includes(':') ? `[${address}]` : address);
            assert.equal(url.port, '4723');
            assert.equal(url.pathname, `/wd/hub/bidi/${SESSION_ID}`);
            mockFakeDriver.verify();
          });
        }
      }

      for (const [rawBasePath, basePath] of [
        ['/wd/hub/', '/wd/hub'],
        ['wd/hub', '/wd/hub'],
        ['/', ''],
      ]) {
        it(`should use the base path of the server routes when --base-path is ${rawBasePath}`, async function () {
          const port = await getTestPort();
          Object.assign(appium.args, {address: TEST_HOST, port, basePath: rawBasePath});
          appium.server = await server({
            routeConfiguringFunction: routeConfiguringFunction(appium),
            port,
            basePath: rawBasePath,
          });
          try {
            mockFakeDriver
              .expects('createSession')
              .once()
              .returns([SESSION_ID, {...BASE_CAPS, webSocketUrl: true}]);

            const {value, error} = await appium.createSession(W3C_CAPS);

            assert.equal(error, undefined);
            assert.equal(value![1].webSocketUrl, `ws://${TEST_HOST}:${port}${basePath}/bidi/${SESSION_ID}`);
            assert.equal(fakeDriver.serverPath, basePath);
          } finally {
            await appium.server.close();
          }
        });
      }

      it(`should call inner driver's createSession with desired capabilities`, async function () {
        mockFakeDriver
          .expects('createSession')
          .once()
          .withExactArgs(W3C_CAPS)
          .returns([SESSION_ID, removeAppiumPrefixes(W3C_PREFIXED_CAPS as NSCapabilities<Constraints>)]);
        await appium.createSession(W3C_CAPS);
        mockFakeDriver.verify();
      });
      it(`should call inner driver's createSession with desired and default capabilities`, async function () {
        const defaultCaps = {'appium:someCap': 'hello'};
        const allCaps = {
          ...W3C_CAPS,
          alwaysMatch: {...W3C_CAPS.alwaysMatch, ...defaultCaps},
        };
        appium.args.defaultCapabilities = defaultCaps;
        mockFakeDriver
          .expects('createSession')
          .once()
          .withArgs(allCaps)
          .returns([SESSION_ID, removeAppiumPrefixes(allCaps.alwaysMatch as NSCapabilities<Constraints>)]);
        await appium.createSession(W3C_CAPS);
        mockFakeDriver.verify();
      });
      it(`should call inner driver's createSession with desired and default capabilities without overriding caps`, async function () {
        // a default capability with the same key as a desired capability
        // should do nothing
        const defaultCaps = {platformName: 'Ersatz'};
        appium.args.defaultCapabilities = defaultCaps;
        mockFakeDriver
          .expects('createSession')
          .once()
          .withArgs(W3C_CAPS)
          .returns([SESSION_ID, removeAppiumPrefixes(W3C_PREFIXED_CAPS as NSCapabilities<Constraints>)]);
        await appium.createSession(W3C_CAPS);
        mockFakeDriver.verify();
      });
      it('should kill all other sessions if sessionOverride is on', async function () {
        appium.configureGlobalFeatures();
        appium.args.sessionOverride = true;

        // mock three sessions that should be removed when the new one is created
        const fakeDrivers = [new FakeDriver(), new FakeDriver(), new FakeDriver()];
        const mockFakeDrivers = fakeDrivers.map((fd) => sandbox.mock(fd));
        mockFakeDrivers[0].expects('deleteSession').once();
        mockFakeDrivers[1]
          .expects('deleteSession')
          .once()
          .throws('Cannot shut down Android driver; it has already shut down');
        mockFakeDrivers[2].expects('deleteSession').once();
        (appium as any).sessions['abc-123-xyz'] = fakeDrivers[0];
        (appium as any).sessions['xyz-321-abc'] = fakeDrivers[1];
        (appium as any).sessions['123-abc-xyz'] = fakeDrivers[2];

        let sessions = await appium.getAppiumSessions();
        assert.strictEqual(sessions.length, 3);

        mockFakeDriver
          .expects('createSession')
          .once()
          .withExactArgs(W3C_CAPS)
          .returns([SESSION_ID, removeAppiumPrefixes(W3C_PREFIXED_CAPS as NSCapabilities<Constraints>)]);
        await appium.createSession(W3C_CAPS);

        sessions = await appium.getAppiumSessions();
        assert.strictEqual(sessions.length, 1);

        for (const mfd of mockFakeDrivers) {
          mfd.verify();
        }
        mockFakeDriver.verify();
      });
      it('should call "createSession" with W3C capabilities argument, if provided', async function () {
        mockFakeDriver.expects('createSession').once().withArgs(W3C_CAPS).returns([SESSION_ID, BASE_CAPS]);
        await appium.createSession(W3C_CAPS);
        mockFakeDriver.verify();
      });
      it('should call "createSession" with W3C capabilities argument with additional provided parameters', async function () {
        const w3cCaps: W3CCapabilities<Constraints> = {
          ...W3C_CAPS,
          alwaysMatch: {
            ...W3C_CAPS.alwaysMatch,
            'appium:someOtherParm': 'someOtherParm',
          },
        };
        const expectedCaps = {
          alwaysMatch: {
            ...w3cCaps.alwaysMatch,
            'appium:someOtherParm': 'someOtherParm',
          },
          firstMatch: [{}],
        };
        mockFakeDriver
          .expects('createSession')
          .once()
          .withArgs(expectedCaps)
          .returns([SESSION_ID, insertAppiumPrefixes(BASE_CAPS as Capabilities<Constraints>)]);

        await appium.createSession(w3cCaps);
        mockFakeDriver.verify();
      });

      it('should assign args to property `cliArgs`', async function () {
        class ArgsDriver extends BaseDriver<Constraints> {}
        const args = {driver: {fake: {randomArg: 1234}}};
        [appium, mockFakeDriver] = getDriverAndFakeDriver(args, ArgsDriver as typeof FakeDriver);
        const {value} = await appium.createSession(W3C_CAPS);
        try {
          assert.deepStrictEqual(fakeDriver.cliArgs, {randomArg: 1234});
        } finally {
          await appium.deleteSession(value![0]);
        }
      });
    });

    describe('newCommandTimeout', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;

      beforeEach(function () {
        [appium] = getDriverAndFakeDriver();
        // FakeDriver publishes a clock lifecycle message on a timer during IPC setup.
        sandbox.stub(fakeDriver, 'onIpcInit').resolves();
      });

      async function startSession() {
        const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        const {value, error} = await appium.executeCommand('createSession', {
          ...W3C_CAPS,
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:newCommandTimeout': 0.25},
        });
        assert.ifError(error);
        assert.ok(Array.isArray(value));
        const [sessionId] = value;
        assert.equal(typeof sessionId, 'string');
        return {clock, sessionId};
      }

      it('should expire the inner session at its original deadline despite umbrella status requests', async function () {
        const {clock, sessionId} = await startSession();

        await clock.tickAsync(125);
        const status = await appium.executeCommand('getStatus');
        assert.partialDeepStrictEqual(status.value, {ready: true});
        await clock.tickAsync(124);
        assert.ok(appium.sessionExists(sessionId));
        await clock.tickAsync(1);
        assert.ok(!appium.driverForSession(sessionId));
      });

      it('should restart the inner timeout when a plugin handles a command without calling next', async function () {
        class SourcePlugin extends BasePlugin {
          /** Return the source without forwarding the command to the driver. */
          async getPageSource() {
            return '<plugin/>';
          }
        }
        setPluginClassesForTest(appium, new Map([[SourcePlugin, 'source']]));
        const {clock, sessionId} = await startSession();

        await clock.tickAsync(125);
        const source = await appium.executeCommand('getPageSource', sessionId);
        assert.equal(source.value, '<plugin/>');
        await clock.tickAsync(249);
        assert.ok(appium.sessionExists(sessionId));
        await clock.tickAsync(1);
        assert.ok(!appium.driverForSession(sessionId));
      });
    });

    describe('deleteSession', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      beforeEach(function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver(SESSION_DISCOVERY_ENABLED);
      });
      afterEach(function () {
        mockFakeDriver.restore();
      });
      it('should remove the session if it is found', async function () {
        appium.configureGlobalFeatures();
        const [sessionId] = (await appium.createSession(W3C_CAPS)).value!;
        let sessions = await appium.getAppiumSessions();
        assert.strictEqual(sessions.length, 1);
        await appium.deleteSession(sessionId);
        sessions = await appium.getAppiumSessions();
        assert.strictEqual(sessions.length, 0);
      });
      it("should call inner driver's deleteSession method", async function () {
        const [sessionId] = (await appium.createSession(W3C_CAPS)).value!;
        mockFakeDriver.expects('deleteSession').once().withExactArgs(sessionId).returns(undefined);
        await appium.deleteSession(sessionId);
        mockFakeDriver.verify();

        // cleanup, since we faked the delete session call
        await (mockFakeDriver as any).object.deleteSession();
      });
      it('should stop routing to the session while the inner driver deletes it', async function () {
        const [sessionId] = (await appium.createSession(W3C_CAPS)).value!;
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const originalDeleteSession = fakeDriver.deleteSession.bind(fakeDriver);
        const innerDeleteSession = sandbox.stub(fakeDriver, 'deleteSession').callsFake(async (id) => {
          await pending;
          await originalDeleteSession(id);
        });
        const deletion = appium.deleteSession(sessionId);
        try {
          assert.strictEqual(appium.sessionExists(sessionId), false);
          await assert.rejects(appium.executeCommand('getPageSource', sessionId), /does not exist/);
          const {error} = await appium.deleteSession(sessionId);
          assert.match(error!.message, /Session not found/);
          assert.strictEqual(innerDeleteSession.callCount, 1);
        } finally {
          finish();
          assert.strictEqual((await deletion).error, undefined);
        }
      });
      it('should keep the session removed when the inner driver fails to delete it', async function () {
        const [sessionId] = (await appium.createSession(W3C_CAPS)).value!;
        sandbox.stub(fakeDriver, 'deleteSession').rejects(new Error('teardown failed'));
        try {
          const {error} = await appium.deleteSession(sessionId);
          assert.match(error!.message, /teardown failed/);
          assert.strictEqual(appium.sessionExists(sessionId), false);
          await assert.rejects(appium.executeCommand('getPageSource', sessionId), /does not exist/);
        } finally {
          await fakeDriver.clearNewCommandTimeout();
        }
      });
      it('should not override a session if the server shuts down meanwhile', async function () {
        appium.args.sessionOverride = true;
        const oldDriver = new FakeDriver();
        const teardown = Promise.withResolvers<void>();
        sandbox.stub(oldDriver, 'deleteSession').returns(teardown.promise);
        appium.sessions['old-session'] = oldDriver;
        mockFakeDriver.expects('createSession').never();
        const creation = appium.createSession(W3C_CAPS);
        await new Promise((resolve) => setImmediate(resolve));
        const shutdown = appium.shutdown();
        teardown.resolve();
        await shutdown;
        const {error} = await creation;
        assert.match(error!.message, /shutting down/);
        mockFakeDriver.verify();
      });
      it('should leave only the last session when two requests override the same session', async function () {
        appium.args.sessionOverride = true;
        const oldDriver = new FakeDriver();
        const teardown = Promise.withResolvers<void>();
        sandbox.stub(oldDriver, 'deleteSession').returns(teardown.promise);
        appium.sessions['old-session'] = oldDriver;
        mockFakeDriver
          .expects('createSession')
          .once()
          .resolves([SESSION_ID, {...BASE_CAPS}]);
        const first = appium.createSession(structuredClone(W3C_CAPS));
        await new Promise((resolve) => setImmediate(resolve));
        const second = appium.createSession(structuredClone(W3C_CAPS));
        await new Promise((resolve) => setImmediate(resolve));
        teardown.resolve();
        assert.match((await first).error!.message, /overridden/);
        assert.strictEqual((await second).value?.[0], SESSION_ID);
        assert.deepStrictEqual(Object.keys(appium.sessions), [SESSION_ID]);
        mockFakeDriver.verify();
        await appium.sessions[SESSION_ID].clearNewCommandTimeout();
      });
      it('should not wait for a stuck session creation and should end its session later', async function () {
        appium.args.sessionOverride = true;
        const stuck = Promise.withResolvers<[string, object]>();
        const creation = mockFakeDriver.expects('createSession').twice();
        creation.onFirstCall().returns(stuck.promise);
        creation.onSecondCall().resolves([SESSION_ID, {...BASE_CAPS}]);
        mockFakeDriver.expects('deleteSession').once().withExactArgs('stuck-session').resolves();
        const first = appium.createSession(structuredClone(W3C_CAPS));
        await new Promise((resolve) => setImmediate(resolve));
        const second = await appium.createSession(structuredClone(W3C_CAPS));
        assert.strictEqual(second.value?.[0], SESSION_ID);
        stuck.resolve(['stuck-session', {...BASE_CAPS}]);
        assert.match((await first).error!.message, /overridden/);
        assert.deepStrictEqual(Object.keys(appium.sessions), [SESSION_ID]);
        mockFakeDriver.verify();
        await appium.sessions[SESSION_ID].clearNewCommandTimeout();
      });
      it('should not start the idle timer of a session overridden while its settings are applied', async function () {
        appium.args.sessionOverride = true;
        const reached = Promise.withResolvers<void>();
        const settings = Promise.withResolvers<void>();
        const creation = mockFakeDriver.expects('createSession').twice();
        creation.onFirstCall().resolves(['first-session', {...BASE_CAPS}]);
        creation.onSecondCall().resolves([SESSION_ID, {...BASE_CAPS}]);
        sandbox.stub(fakeDriver, 'isW3CProtocol').returns(true);
        mockFakeDriver
          .expects('updateSettings')
          .once()
          .callsFake(async () => {
            reached.resolve();
            await settings.promise;
          });
        mockFakeDriver.expects('deleteSession').once().withExactArgs('first-session').resolves();
        mockFakeDriver.expects('startNewCommandTimeout').once().resolves();
        const caps = structuredClone(W3C_CAPS);
        (caps.alwaysMatch as any)['appium:settings'] = {ignoreUnimportantViews: true};
        const first = appium.createSession(caps);
        await reached.promise;
        const second = await appium.createSession(structuredClone(W3C_CAPS));
        assert.strictEqual(second.value?.[0], SESSION_ID);
        settings.resolve();
        assert.match((await first).error!.message, /overridden/);
        mockFakeDriver.verify();
      });
      it('should not let a request with a slow driver lookup override a newer session', async function () {
        appium.args.sessionOverride = true;
        const findMatchingDriver = (appium as any).driverConfig.findMatchingDriver;
        const match = findMatchingDriver();
        const lookup = Promise.withResolvers<typeof match>();
        findMatchingDriver.onSecondCall().returns(lookup.promise);
        mockFakeDriver
          .expects('createSession')
          .once()
          .resolves([SESSION_ID, {...BASE_CAPS}]);
        mockFakeDriver.expects('deleteSession').never();
        const first = appium.createSession(structuredClone(W3C_CAPS));
        const second = await appium.createSession(structuredClone(W3C_CAPS));
        assert.strictEqual(second.value?.[0], SESSION_ID);
        lookup.resolve(match);
        assert.match((await first).error!.message, /overridden/);
        assert.deepStrictEqual(Object.keys(appium.sessions), [SESSION_ID]);
        mockFakeDriver.verify();
        await appium.sessions[SESSION_ID].clearNewCommandTimeout();
      });
      it('should not let a request with a failed driver lookup override an older one', async function () {
        appium.args.sessionOverride = true;
        const created = Promise.withResolvers<[string, object]>();
        const findMatchingDriver = (appium as any).driverConfig.findMatchingDriver;
        findMatchingDriver.onSecondCall().rejects(new Error('no such driver'));
        mockFakeDriver.expects('createSession').once().returns(created.promise);
        mockFakeDriver.expects('deleteSession').never();
        const first = appium.createSession(structuredClone(W3C_CAPS));
        await new Promise((resolve) => setImmediate(resolve));
        const second = await appium.createSession(structuredClone(W3C_CAPS));
        assert.match(second.error!.message, /no such driver/);
        created.resolve([SESSION_ID, {...BASE_CAPS}]);
        assert.strictEqual((await first).value?.[0], SESSION_ID);
        mockFakeDriver.verify();
        await appium.sessions[SESSION_ID].clearNewCommandTimeout();
      });
      it('should not return a session which the driver has shut down while its IPC was assigned', async function () {
        sandbox.stub(fakeDriver as any, 'assignIpc').callsFake(async () => {
          await fakeDriver.startUnexpectedShutdown();
        });
        const innerDeleteSession = sandbox.spy(fakeDriver, 'deleteSession');
        const {error} = await appium.createSession(structuredClone(W3C_CAPS));
        assert.match(error!.message, /has ended/);
        assert.deepStrictEqual(Object.keys(appium.sessions), []);
        assert.strictEqual(innerDeleteSession.callCount, 1);
      });
      it('should not return a session which the driver has shut down while its settings were applied', async function () {
        sandbox.stub(fakeDriver, 'isW3CProtocol').returns(true);
        sandbox.stub(fakeDriver, 'updateSettings').callsFake(async () => {
          await fakeDriver.startUnexpectedShutdown();
        });
        const startTimer = sandbox.spy(fakeDriver, 'startNewCommandTimeout');
        const caps = structuredClone(W3C_CAPS);
        (caps.alwaysMatch as any)['appium:settings'] = {ignoreUnimportantViews: true};
        const {error} = await appium.createSession(caps);
        assert.match(error!.message, /has ended/);
        assert.strictEqual(startTimer.callCount, 0);
      });
      it('should not leave the idle timer running for a session which has ended while it was starting', async function () {
        const startTimer = fakeDriver.startNewCommandTimeout.bind(fakeDriver);
        sandbox.stub(fakeDriver, 'startNewCommandTimeout').callsFake(async () => {
          await fakeDriver.startUnexpectedShutdown();
          await startTimer();
        });
        const {error} = await appium.createSession(structuredClone(W3C_CAPS));
        assert.match(error!.message, /has ended/);
        assert.strictEqual((fakeDriver as any).noCommandTimer, null);
      });
      it('should not return a session overridden while its idle timer was starting', async function () {
        appium.args.sessionOverride = true;
        const reached = Promise.withResolvers<void>();
        const timer = Promise.withResolvers<void>();
        const creation = mockFakeDriver.expects('createSession').twice();
        creation.onFirstCall().resolves(['first-session', {...BASE_CAPS}]);
        creation.onSecondCall().resolves([SESSION_ID, {...BASE_CAPS}]);
        const idleTimer = mockFakeDriver.expects('startNewCommandTimeout').twice();
        idleTimer.onFirstCall().callsFake(async () => {
          reached.resolve();
          await timer.promise;
        });
        idleTimer.onSecondCall().resolves();
        mockFakeDriver.expects('deleteSession').once().withExactArgs('first-session').resolves();
        const first = appium.createSession(structuredClone(W3C_CAPS));
        await reached.promise;
        const second = await appium.createSession(structuredClone(W3C_CAPS));
        assert.strictEqual(second.value?.[0], SESSION_ID);
        timer.resolve();
        assert.match((await first).error!.message, /overridden/);
        assert.deepStrictEqual(Object.keys(appium.sessions), [SESSION_ID]);
        mockFakeDriver.verify();
      });
      it('should end a session whose driver finishes creating it after the server shuts down', async function () {
        const created = Promise.withResolvers<[string, object]>();
        mockFakeDriver.expects('createSession').once().returns(created.promise);
        mockFakeDriver.expects('deleteSession').once().resolves();
        const creation = appium.createSession(W3C_CAPS);
        await new Promise((resolve) => setImmediate(resolve));
        await appium.shutdown();
        created.resolve([SESSION_ID, {...BASE_CAPS}]);
        const {error} = await creation;
        assert.match(error!.message, /shutting down/);
        assert.deepStrictEqual(Object.keys(appium.sessions), []);
        mockFakeDriver.verify();
      });
      it('should end a session only once if the server shuts down while it is initializing', async function () {
        const reached = Promise.withResolvers<void>();
        const ipc = Promise.withResolvers<void>();
        sandbox.stub(fakeDriver as any, 'assignIpc').callsFake(async () => {
          reached.resolve();
          await ipc.promise;
        });
        const innerDeleteSession = sandbox.spy(fakeDriver, 'deleteSession');
        const creation = appium.createSession(structuredClone(W3C_CAPS));
        await reached.promise;
        await appium.shutdown();
        ipc.resolve();
        const {error} = await creation;
        assert.match(error!.message, /shutting down/);
        assert.strictEqual(innerDeleteSession.callCount, 1);
      });
      it('should wait for a session that is being deleted before overriding it', async function () {
        appium.args.sessionOverride = true;
        const oldDriver = new FakeDriver();
        (appium as any).sessions['old-session'] = oldDriver;
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const events: string[] = [];
        sandbox.stub(oldDriver, 'deleteSession').callsFake(async () => {
          await pending;
          events.push('old session deleted');
        });
        mockFakeDriver
          .expects('createSession')
          .once()
          .callsFake(async () => {
            events.push('new session created');
            return [SESSION_ID, {...BASE_CAPS}];
          });
        const deletion = appium.deleteSession('old-session');
        const creation = appium.createSession(W3C_CAPS);
        try {
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepStrictEqual(events, []);
        } finally {
          finish();
        }
        assert.strictEqual((await deletion).error, undefined);
        assert.strictEqual((await creation).error, undefined);
        assert.deepStrictEqual(events, ['old session deleted', 'new session created']);
        await appium.deleteSession(SESSION_ID);
      });
      it('should wait for a session that is being deleted when the server shuts down', async function () {
        const [sessionId] = (await appium.createSession(W3C_CAPS)).value!;
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const originalDeleteSession = fakeDriver.deleteSession.bind(fakeDriver);
        const innerDeleteSession = sandbox.stub(fakeDriver, 'deleteSession').callsFake(async (id) => {
          await pending;
          await originalDeleteSession(id);
        });
        const deletion = appium.deleteSession(sessionId);
        let isShutDown = false;
        const shutdown = appium.shutdown().then(() => {
          isShutDown = true;
        });
        try {
          await new Promise((resolve) => setImmediate(resolve));
          assert.strictEqual(isShutDown, false);
        } finally {
          finish();
        }
        await shutdown;
        assert.strictEqual((await deletion).error, undefined);
        assert.strictEqual(innerDeleteSession.callCount, 1);
      });
    });
    describe('shutdown', function () {
      it('should wait for the other sessions if a driver fails to end its session', async function () {
        const [appium] = getDriverAndFakeDriver();
        const teardown = Promise.withResolvers<void>();
        const slowDriver = new FakeDriver();
        const failingDriver = new FakeDriver();
        sandbox.stub(slowDriver, 'startUnexpectedShutdown').returns(teardown.promise);
        sandbox.stub(failingDriver, 'startUnexpectedShutdown').rejects(new Error('teardown failed'));
        Object.assign(appium.sessions, {slow: slowDriver, failing: failingDriver});
        const shutdown = appium.shutdown();
        // Node.js reports an unhandled rejection after the microtasks, which ends the server process
        await new Promise((resolve) => setImmediate(resolve));
        teardown.resolve();
        await shutdown;
      });
    });
    describe('executeCommand', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      beforeEach(function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver();
        (appium as any).sessions[SESSION_ID] = fakeDriver;
      });
      afterEach(function () {
        mockFakeDriver.restore();
      });

      for (const fails of [false, true]) {
        it(`should restore idle expiry after a plugin proxies a ${fails ? 'failing' : 'successful'} command`, async function () {
          const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
          fakeDriver.sessionId = SESSION_ID;
          fakeDriver.newCommandTimeoutMs = 1000;
          class PassThroughPlugin extends BasePlugin {
            async getPageSource(next: () => Promise<unknown>) {
              return await next();
            }
          }
          appium.sessionPlugins[SESSION_ID] = [new PassThroughPlugin('passthrough')];
          const proxy = sandbox.stub(fakeDriver, 'proxyCommand');
          if (fails) {
            proxy.rejects(new Error('proxy failed'));
          } else {
            proxy.resolves('<source/>');
          }
          try {
            await fakeDriver.startNewCommandTimeout();
            const result = await runWithProxyReq(
              {originalUrl: `/session/${SESSION_ID}/source`, method: 'GET'} as any,
              () => appium.executeCommand('getPageSource', SESSION_ID),
            );
            assert.equal(Boolean(result.error), fails);
            await clock.tickAsync(999);
            assert.equal(fakeDriver.sessionId, SESSION_ID);
            await clock.tickAsync(1);
            assert.equal(fakeDriver.sessionId, null);
          } finally {
            await fakeDriver.clearNewCommandTimeout();
          }
        });
      }

      it('should protect plugin post-processing from overlapping HTTP commands and restore expiry on failure', async function () {
        const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        fakeDriver.sessionId = SESSION_ID;
        fakeDriver.newCommandTimeoutMs = 1000;
        let finishPostProcessing!: () => void;
        const postProcessing = new Promise<void>((resolve) => {
          finishPostProcessing = resolve;
        });
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
          markStarted = resolve;
        });
        class PostProcessingPlugin extends BasePlugin {
          async getPageSource(next: () => Promise<unknown>) {
            await next();
            markStarted();
            await postProcessing;
            throw new Error('post-processing failed');
          }
        }
        appium.sessionPlugins[SESSION_ID] = [new PostProcessingPlugin('postprocessing')];
        sandbox.stub(fakeDriver, 'getPageSource').resolves('<source/>');
        const command = appium.executeCommand('getPageSource', SESSION_ID);
        try {
          await started;
          await fakeDriver.executeCommand('getStatus');
          await clock.tickAsync(2000);
          assert.equal(fakeDriver.sessionId, SESSION_ID);
          finishPostProcessing();
          assert.match((await command).error!.message, /post-processing failed/);
          await clock.tickAsync(1000);
          assert.equal(fakeDriver.sessionId, null);
        } finally {
          finishPostProcessing();
          await command;
          await fakeDriver.clearNewCommandTimeout();
        }
      });

      it('should return a script result whose value looks like an error over http', async function () {
        const scriptResult = {
          protocol: 'W3C',
          value: {error: 'no such element', message: 'ordinary script data'},
        };
        fakeDriver.sessionId = SESSION_ID;
        sandbox.stub(fakeDriver, 'execute').resolves(scriptResult);
        const port = await getTestPort();
        const appiumServer = await server({routeConfiguringFunction: routeConfiguringFunction(appium), port});
        try {
          const {status, data} = await httpPost(`http://${TEST_HOST}:${port}/session/${SESSION_ID}/execute/sync`, {
            script: 'return arguments[0]',
            args: [scriptResult],
          });
          assert.equal(status, 200);
          assert.deepStrictEqual(data.value, scriptResult);
        } finally {
          await fakeDriver.clearNewCommandTimeout();
          await appiumServer.close();
        }
      });

      for (const scriptResult of [
        {href: 'https://example.com/home', host: 'example.com', protocol: 'https:'},
        {protocol: 'https:', value: 'https://example.com/home'},
        {protocol: 'W3C', value: 5},
      ]) {
        it(`should return a script result with a protocol field: ${JSON.stringify(scriptResult)}`, async function () {
          fakeDriver.protocol = 'W3C';
          sandbox.stub(fakeDriver, 'execute').resolves(scriptResult);

          const result = await appium.executeCommand('execute', 'return window.location', [], SESSION_ID);

          assert.equal(result.protocol, 'W3C');
          assert.deepStrictEqual(result.value, scriptResult);
        });
      }

      it('should not leak the ambient proxy request into a command a plugin re-enters via executeCommand', async function () {
        // a plugin handling the outer (proxy-deferred) command, which re-enters dispatch for an
        // unrelated command before deferring to the rest of the chain
        class ReentrantPlugin extends BasePlugin {
          async getPageSource(next: () => Promise<unknown>) {
            await appium.executeCommand('getWindowHandle', SESSION_ID);
            return await next();
          }
        }
        appium.sessionPlugins[SESSION_ID] = [new ReentrantPlugin('reentrant')];

        // the re-entered command should run normally, not be proxied
        sandbox.stub(fakeDriver, 'getWindowHandle').resolves('a-handle');
        // only the outer command, which the ambient context was actually set up for, gets proxied
        mockFakeDriver
          .expects('proxyCommand')
          .once()
          .withExactArgs('/session/x/context', 'POST', {name: 'NATIVE_APP'})
          .resolves('<<proxied>>');

        const fakeReq = {originalUrl: '/session/x/context', method: 'POST', body: {name: 'NATIVE_APP'}} as any;
        const res = await runWithProxyReq(fakeReq, () => appium.executeCommand('getPageSource', SESSION_ID));

        mockFakeDriver.verify();
        assert.strictEqual(res.value, '<<proxied>>');
      });

      it('should serialize proxied commands even when a plugin handles them', async function () {
        class PassThroughPlugin extends BasePlugin {
          async getPageSource(next: () => Promise<unknown>) {
            return await next();
          }
        }
        appium.sessionPlugins[SESSION_ID] = [new PassThroughPlugin('passthrough')];
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const proxy = sandbox.stub(fakeDriver, 'proxyCommand');
        proxy.onFirstCall().callsFake(async () => (await pending) as any);
        proxy.onSecondCall().resolves('<source/>');
        const call = () =>
          runWithProxyReq({originalUrl: `/session/${SESSION_ID}/source`, method: 'GET'} as any, () =>
            appium.executeCommand('getPageSource', SESSION_ID),
          );
        const commands = Promise.all([call(), call()]);
        try {
          await new Promise((resolve) => setImmediate(resolve));
          assert.equal(proxy.callCount, 1);
          finish();
          const results = await commands;
          assert.equal(results[1].value, '<source/>');
          assert.equal(proxy.callCount, 2);
        } finally {
          finish();
          await commands;
          await fakeDriver.clearNewCommandTimeout();
        }
      });

      it('should keep the plugin instances of concurrently created sessions apart', async function () {
        const releases = new Map<string, () => void>();
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
          markStarted = resolve;
        });
        class SessionStatePlugin extends BasePlugin {
          deviceNames: string[] = [];
          async createSession(next: () => Promise<unknown>, driver: unknown, caps: W3CCapabilities<Constraints>) {
            const deviceName = caps.alwaysMatch?.['appium:deviceName'] as string;
            this.deviceNames.push(deviceName);
            await new Promise<void>((resolve) => {
              releases.set(deviceName, resolve);
              if (releases.size === 2) {
                markStarted();
              }
            });
            return await next();
          }
        }
        class ProbeDriver extends BaseDriver<Constraints> {}
        (appium as any).driverConfig = {
          findMatchingDriver: sandbox.stub().returns({driver: ProbeDriver, version: '1.2.3', driverName: 'probe'}),
        };
        setPluginClassesForTest(appium, new Map<any, string>([[SessionStatePlugin, 'state']]));
        const caps = (deviceName: string) => ({
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:deviceName': deviceName, 'appium:newCommandTimeout': 0},
          firstMatch: [{}],
        });
        const first = appium.executeCommand('createSession', caps('first'));
        const second = appium.executeCommand('createSession', caps('second'));
        await started;
        releases.get('second')!();
        const [secondId] = (await second).value as [string];
        releases.get('first')!();
        const [firstId] = (await first).value as [string];
        try {
          for (const [sessionId, deviceName] of [
            [firstId, 'first'],
            [secondId, 'second'],
          ]) {
            const [plugin] = appium.pluginsForSession(sessionId) as SessionStatePlugin[];
            assert.deepStrictEqual(plugin.deviceNames, [deviceName]);
          }
        } finally {
          await appium.deleteSession(firstId);
          await appium.deleteSession(secondId);
        }
      });

      for (const throwsError of [true, false]) {
        it(`should delete a session when a plugin throws ${throwsError ? 'an Error' : 'a string'} after creating it`, async function () {
          const failure = throwsError ? new Error('plugin setup failed') : 'plugin setup failed';
          let createdSessionId: string | null = null;
          class FailingPlugin extends BasePlugin {
            async createSession(next: () => Promise<unknown>) {
              await next();
              createdSessionId = fakeDriver.sessionId;
              throw failure;
            }
          }
          setPluginClassesForTest(appium, new Map([[FailingPlugin, 'failing']]));
          delete appium.sessions[SESSION_ID]; // Remove the placeholder from the executeCommand fixture.
          const deleteSession = sandbox.spy(fakeDriver, 'deleteSession');
          const caps = {
            ...W3C_CAPS,
            alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:newCommandTimeout': 0},
          };

          try {
            const result = await appium.executeCommand('createSession', caps);
            if (failure instanceof Error) {
              assert.strictEqual(result.error, failure);
            } else {
              assert.strictEqual(result.error?.message, failure);
            }
            assert.ok(createdSessionId, 'the inner driver must create a session before the plugin fails');
            assert.strictEqual(appium.sessionExists(createdSessionId), false);
            assert.strictEqual(appium.sessionIpcs[createdSessionId], undefined);
            assert.strictEqual(fakeDriver.sessionId, null);
            assert.deepStrictEqual(deleteSession.args, [[createdSessionId]]);
          } finally {
            if (createdSessionId && appium.sessionExists(createdSessionId)) {
              await appium.deleteSession(createdSessionId);
            }
          }
        });
      }

      it('should not return a session which has ended while a plugin was still working on it', async function () {
        class SlowPlugin extends BasePlugin {
          async createSession(next: () => Promise<unknown>) {
            const result = await next();
            await fakeDriver.startUnexpectedShutdown();
            return result;
          }
        }
        setPluginClassesForTest(appium, new Map([[SlowPlugin, 'slow']]));
        delete appium.sessions[SESSION_ID];
        const result = await appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        assert.match(result.error!.message, /has ended/);
        assert.strictEqual(result.value, undefined);
        assert.deepStrictEqual(Object.keys(appium.sessions), []);
        assert.deepStrictEqual(Object.keys(appium.sessionPlugins), []);
      });

      it('should return a session which a plugin has created without the default handler', async function () {
        class RelayPlugin extends BasePlugin {
          async createSession() {
            return ['remote-session', {...BASE_CAPS}, 'W3C'];
          }
        }
        setPluginClassesForTest(appium, new Map([[RelayPlugin, 'relay']]));
        const result = await appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        assert.strictEqual(result.error, undefined);
        assert.strictEqual((result.value as string[])[0], 'remote-session');
        assert.ok(appium.sessionPlugins['remote-session'][0] instanceof RelayPlugin);
      });

      it('should not let an older request override a newer session after its plugin has waited', async function () {
        appium.args.sessionOverride = true;
        const wait = Promise.withResolvers<void>();
        let calls = 0;
        class WaitingPlugin extends BasePlugin {
          async createSession(next: () => Promise<unknown>) {
            if (calls++ === 0) {
              await wait.promise;
            }
            return await next();
          }
        }
        setPluginClassesForTest(appium, new Map([[WaitingPlugin, 'waiting']]));
        delete appium.sessions[SESSION_ID];
        const first = appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        const second = await appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        const [sessionId] = second.value as string[];
        wait.resolve();
        assert.match((await first).error!.message, /overridden/);
        assert.deepStrictEqual(Object.keys(appium.sessions), [sessionId]);
        await appium.deleteSession(sessionId);
      });

      for (const callsDriver of [false, true]) {
        it(`should keep the order of a request whose plugin calls next() from a callback${callsDriver ? ' and another one calls the driver' : ''}`, async function () {
          appium.args.sessionOverride = true;
          let runFirstRequest: (() => void) | undefined;
          class DevicePlugin extends BasePlugin {
            async createSession(next: () => Promise<unknown>) {
              if (runFirstRequest) {
                return await next();
              }
              return await new Promise((resolve, reject) => {
                runFirstRequest = () => next().then(resolve, reject);
              });
            }
          }
          class CapsPlugin extends BasePlugin {
            async createSession(next: () => Promise<unknown>, driver: any, ...args: any[]) {
              return callsDriver ? await driver.createSession(...args) : await next();
            }
          }
          setPluginClassesForTest(
            appium,
            new Map<any, string>([
              [CapsPlugin, 'caps'],
              [DevicePlugin, 'device'],
            ]),
          );
          delete appium.sessions[SESSION_ID];
          const first = appium.executeCommand('createSession', structuredClone(W3C_CAPS));
          const second = await appium.executeCommand('createSession', structuredClone(W3C_CAPS));
          const [sessionId] = second.value as string[];
          runFirstRequest!();
          assert.match((await first).error!.message, /overridden/);
          assert.deepStrictEqual(Object.keys(appium.sessions), [sessionId]);
          await appium.deleteSession(sessionId);
        });
      }

      it('should not return an ended session to a plugin which ran the default handler from a callback', async function () {
        const waiting = Promise.withResolvers<() => void>();
        class DevicePlugin extends BasePlugin {
          async createSession(next: () => Promise<unknown>) {
            const result = await new Promise((resolve, reject) => {
              waiting.resolve(() => next().then(resolve, reject));
            });
            await fakeDriver.startUnexpectedShutdown();
            return result;
          }
        }
        setPluginClassesForTest(appium, new Map([[DevicePlugin, 'device']]));
        delete appium.sessions[SESSION_ID];
        const creation = appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        (await waiting.promise)();
        const result = await creation;
        assert.match(result.error!.message, /has ended/);
        assert.deepStrictEqual(Object.keys(appium.sessionPlugins), []);
      });

      it('should not return a session which has ended while its plugins were getting the IPC', async function () {
        class IpcPlugin extends BasePlugin {
          override async onIpcInit() {
            await fakeDriver.startUnexpectedShutdown();
          }
        }
        const assignIpc = sandbox.stub();
        class NextPlugin extends BasePlugin {
          assignIpc = assignIpc;
        }
        setPluginClassesForTest(
          appium,
          new Map<any, string>([
            [IpcPlugin, 'ipc'],
            [NextPlugin, 'next'],
          ]),
        );
        delete appium.sessions[SESSION_ID];
        const result = await appium.executeCommand('createSession', structuredClone(W3C_CAPS));
        assert.match(result.error!.message, /has ended/);
        assert.deepStrictEqual(Object.keys(appium.sessions), []);
        assert.strictEqual(assignIpc.callCount, 0);
        assert.deepStrictEqual(Object.keys(appium.sessionPlugins), []);
      });

      it('should delete a session when driver startup finishes after the plugin fails', async function () {
        const failure = new Error('plugin setup failed');
        const startupEntered = Promise.withResolvers<void>();
        const releaseStartup = Promise.withResolvers<void>();
        let pendingStartup: Promise<unknown> | undefined;
        class FailingPlugin extends BasePlugin {
          async createSession(next: () => Promise<unknown>) {
            pendingStartup = next();
            await startupEntered.promise;
            throw failure;
          }
        }
        setPluginClassesForTest(appium, new Map([[FailingPlugin, 'failing']]));
        delete appium.sessions[SESSION_ID];
        const createSession = fakeDriver.createSession.bind(fakeDriver);
        sandbox.stub(fakeDriver, 'createSession').callsFake(async (caps) => {
          startupEntered.resolve();
          await releaseStartup.promise;
          return await createSession(caps);
        });
        const deleteSession = sandbox.spy(fakeDriver, 'deleteSession');
        const caps = {
          ...W3C_CAPS,
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:newCommandTimeout': 0},
        };

        try {
          const result = await appium.executeCommand('createSession', caps);
          assert.strictEqual(result.error, failure);
          assert.strictEqual(deleteSession.callCount, 0);
          assert.ok(pendingStartup);
          releaseStartup.resolve();
          const {value} = (await pendingStartup) as {value: [string]};
          const [sessionId] = value;
          assert.strictEqual(appium.sessionExists(sessionId), false);
          assert.strictEqual(appium.sessionIpcs[sessionId], undefined);
          assert.strictEqual(appium.sessionPlugins[sessionId], undefined);
          assert.strictEqual(fakeDriver.sessionId, null);
          assert.deepStrictEqual(deleteSession.args, [[sessionId]]);
        } finally {
          releaseStartup.resolve();
          await pendingStartup;
          if (fakeDriver.sessionId && appium.sessionExists(fakeDriver.sessionId)) {
            await appium.deleteSession(fakeDriver.sessionId);
          }
        }
      });

      for (const retryFails of [true, false]) {
        it(`should delete the first session when a plugin retry ${retryFails ? 'fails' : 'succeeds'}`, async function () {
          class RetryingPlugin extends BasePlugin {
            async createSession(next: () => Promise<unknown>) {
              await next();
              return await next();
            }
          }
          const retryDriver = new FakeDriver();
          const retryError = new Error('retry driver failed to start');
          if (retryFails) {
            sandbox.stub(retryDriver, 'createSession').rejects(retryError);
          }
          const driverMatch = (driver: FakeDriver) => ({
            driver: function Driver() {
              return driver;
            },
            version: '1.2.3',
            driverName: 'fake',
          });
          (appium as any).driverConfig = {
            findMatchingDriver: sandbox
              .stub()
              .onFirstCall()
              .returns(driverMatch(fakeDriver))
              .onSecondCall()
              .returns(driverMatch(retryDriver)),
          };
          setPluginClassesForTest(appium, new Map([[RetryingPlugin, 'retrying']]));
          delete appium.sessions[SESSION_ID];
          const firstStartup = sandbox.spy(fakeDriver, 'createSession');
          const deleteFirstSession = sandbox.spy(fakeDriver, 'deleteSession');
          const deleteRetrySession = sandbox.spy(retryDriver, 'deleteSession');
          const caps = {
            ...W3C_CAPS,
            alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:newCommandTimeout': 0},
          };

          try {
            const result = await appium.executeCommand('createSession', caps);
            const [firstId] = await firstStartup.returnValues[0];
            if (retryFails) {
              assert.strictEqual(result.error, retryError);
              assert.deepStrictEqual(Object.keys(appium.sessions), []);
            } else {
              const [returnedId] = result.value as [string];
              assert.strictEqual(returnedId, retryDriver.sessionId);
              assert.notStrictEqual(returnedId, firstId);
              assert.strictEqual(appium.sessions[returnedId], retryDriver);
              assert.ok(appium.sessionIpcs[returnedId]);
              assert.ok(appium.sessionPlugins[returnedId][0] instanceof RetryingPlugin);
            }
            assert.strictEqual(appium.sessionExists(firstId), false);
            assert.strictEqual(appium.sessionIpcs[firstId], undefined);
            assert.strictEqual(appium.sessionPlugins[firstId], undefined);
            assert.deepStrictEqual(deleteFirstSession.args, [[firstId]]);
            assert.strictEqual(deleteRetrySession.callCount, 0);
          } finally {
            for (const id of Object.keys(appium.sessions)) {
              await appium.deleteSession(id);
            }
          }
        });
      }

      it('should not reuse the plugin instances of a failed createSession', async function () {
        class SessionStatePlugin extends BasePlugin {
          deviceNames: string[] = [];
          async createSession(next: () => Promise<unknown>, driver: unknown, caps: W3CCapabilities<Constraints>) {
            this.deviceNames.push(caps.alwaysMatch?.['appium:deviceName'] as string);
            return await next();
          }
        }
        class FailingDriver extends BaseDriver<Constraints> {
          override async createSession(): Promise<never> {
            throw new Error('cannot start the session');
          }
        }
        class ProbeDriver extends BaseDriver<Constraints> {}
        (appium as any).driverConfig = {
          findMatchingDriver: sandbox
            .stub()
            .onFirstCall()
            .returns({driver: FailingDriver, version: '1.2.3', driverName: 'probe'})
            .onSecondCall()
            .returns({driver: ProbeDriver, version: '1.2.3', driverName: 'probe'}),
        };
        setPluginClassesForTest(appium, new Map<any, string>([[SessionStatePlugin, 'state']]));
        const caps = (deviceName: string) => ({
          alwaysMatch: {...W3C_CAPS.alwaysMatch, 'appium:deviceName': deviceName, 'appium:newCommandTimeout': 0},
          firstMatch: [{}],
        });
        const failed = await appium.executeCommand('createSession', caps('failing'));
        assert.match(failed.error!.message, /cannot start the session/);
        const [sessionId] = (await appium.executeCommand('createSession', caps('working'))).value as [string];
        try {
          const [plugin] = appium.pluginsForSession(sessionId) as SessionStatePlugin[];
          assert.deepStrictEqual(plugin.deviceNames, ['working']);
        } finally {
          await appium.deleteSession(sessionId);
        }
      });
    });
    describe('configureDriverFeatures', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;

      async function getDriverInstance(
        appiumArgs: any,
        {driverName = 'fake', automationName = 'Fake', logs = [] as string[]} = {},
      ): Promise<FakeDriver> {
        appium = new AppiumDriver(appiumArgs);
        sandbox.stub(appium.log, 'info').callsFake((message) => {
          logs.push(String(message));
        });
        appium.configureGlobalFeatures();
        const fakeDriver = new FakeDriver();
        // createSession is mocked below, so set the name used by feature checks explicitly.
        fakeDriver.opts.automationName = automationName;
        const mockFakeDriver = sandbox.mock(fakeDriver);
        const mockedDriverReturnerClass = function Driver() {
          return fakeDriver;
        };

        // stub does not satisfy DriverConfig typing
        (appium as any).driverConfig = {
          installedExtensions: {[driverName]: {automationName}},
          findMatchingDriver: sandbox.stub().returns({
            driver: mockedDriverReturnerClass,
            version: '1.2.3',
            driverName,
          }),
        };

        mockFakeDriver
          .expects('createSession')
          .once()
          .withExactArgs(W3C_CAPS)
          .returns([SESSION_ID, removeAppiumPrefixes(W3C_PREFIXED_CAPS as NSCapabilities<Constraints>)]);
        await appium.createSession(W3C_CAPS);

        return fakeDriver;
      }
      afterEach(async function () {
        await appium.deleteSession(SESSION_ID);
      });
      it(`should not apply any insecure features by default`, async function () {
        fakeDriver = await getDriverInstance({});
        assert.strictEqual(fakeDriver.allowInsecure.length, 0);
        assert.strictEqual(fakeDriver.denyInsecure.length, 0);
        assert.strictEqual(fakeDriver.relaxedSecurityEnabled, false);
      });
      it(`should apply relaxed security`, async function () {
        fakeDriver = await getDriverInstance({relaxedSecurityEnabled: true});
        assert.strictEqual(fakeDriver.relaxedSecurityEnabled, true);
      });
      for (const {name, features, expected, driverNames} of [
        {
          name: 'apply global-scope insecure features',
          features: ['*:foo'],
          expected: ['*:foo'],
        },
        {
          name: 'apply driver-scope insecure features only if the automationName matches',
          features: ['fake:foo', 'real:bar'],
          expected: ['fake:foo'],
        },
        {
          name: 'apply automationName-scoped features when the install name differs',
          features: ['MyAutomation:foo', 'real:bar'],
          expected: ['MyAutomation:foo'],
          driverNames: {driverName: 'my-driver', automationName: 'MyAutomation'},
        },
        {
          name: 'match the feature prefix case-insensitively',
          features: ['FAKE:foo', 'Fake:bar'],
          expected: ['FAKE:foo', 'Fake:bar'],
        },
      ]) {
        for (const option of ['allowInsecure', 'denyInsecure'] as const) {
          it(`should ${name} in ${option}`, async function () {
            fakeDriver = await getDriverInstance({[option]: features}, driverNames);
            assert.deepStrictEqual(fakeDriver[option], expected);
          });
        }
      }

      for (const option of ['allowInsecure', 'denyInsecure'] as const) {
        it(`should preserve permission decisions and warn instead of logging install-name ${option} entries as applied`, async function () {
          const logs: string[] = [];
          fakeDriver = await getDriverInstance(
            {[option]: ['my-driver:foo'], relaxedSecurityEnabled: option === 'denyInsecure'},
            {driverName: 'my-driver', automationName: 'MyAutomation', logs},
          );
          assert.deepStrictEqual(fakeDriver[option], []);
          assert.equal(
            logs.some((message) => message.includes('my-driver:foo')),
            false,
          );
          assert.equal(
            logs.some((message) => message.includes('Explicitly')),
            false,
          );
          assert.equal(fakeDriver.isFeatureEnabled('foo'), option === 'denyInsecure');
        });
      }

      it(`should log and apply automationName and wildcard entries when the install name differs`, async function () {
        const logs: string[] = [];
        fakeDriver = await getDriverInstance(
          {
            allowInsecure: ['my-driver:unused', 'MYAUTOMATION:foo', '*:bar'],
            denyInsecure: ['my-driver:unused', 'myautomation:foo', '*:baz'],
          },
          {driverName: 'my-driver', automationName: 'MyAutomation', logs},
        );
        assert.deepStrictEqual(fakeDriver.allowInsecure, ['MYAUTOMATION:foo', '*:bar']);
        assert.deepStrictEqual(fakeDriver.denyInsecure, ['myautomation:foo', '*:baz']);
        assert.equal(
          logs.some((message) => message.includes('my-driver:unused')),
          false,
        );
        for (const feature of ['MYAUTOMATION:foo', '*:bar', 'myautomation:foo', '*:baz']) {
          assert.ok(logs.some((message) => message.trim() === feature));
        }
        assert.equal(fakeDriver.isFeatureEnabled('foo'), false);
        assert.equal(fakeDriver.isFeatureEnabled('bar'), true);
        assert.equal(fakeDriver.isFeatureEnabled('baz'), false);
      });
    });
    describe('insecure features with driver resolution', function () {
      for (const {name, args, enabled, warning} of [
        {name: 'automationName allow', args: {allowInsecure: ['MYAUTOMATION:foo']}, enabled: true, warning: false},
        {
          name: 'automationName deny',
          args: {relaxedSecurityEnabled: true, denyInsecure: ['MyAutomation:foo']},
          enabled: false,
          warning: false,
        },
        {name: 'install-name allow', args: {allowInsecure: ['MY-DRIVER:foo']}, enabled: false, warning: true},
        {
          name: 'install-name deny',
          args: {relaxedSecurityEnabled: true, denyInsecure: ['my-driver:foo']},
          enabled: true,
          warning: true,
        },
        {
          name: 'wildcard deny',
          args: {relaxedSecurityEnabled: true, denyInsecure: ['*:foo']},
          enabled: false,
          warning: false,
        },
        {name: 'unrelated scope', args: {allowInsecure: ['other:foo']}, enabled: false, warning: false},
      ]) {
        it(`should resolve the manifest and preserve permission decisions for ${name}`, async function () {
          const manifest = Manifest.getInstance(join(tmpdir(), `appium-security-${randomUUID()}`));
          manifest.setExtension('driver', 'my-driver', {
            pkgName: 'appium-probe-driver',
            automationName: 'MyAutomation',
            mainClass: 'ProbeDriver',
            platformNames: ['TestOS'],
            version: '1.0.0',
            installSpec: 'appium-probe-driver',
            installType: 'npm',
            installPath: '/unused',
          });
          class ProbeDriver extends BaseDriver<Constraints> {}
          const config = DriverConfig.create(manifest);
          // Replace package loading only; matching and session creation use their real implementations.
          sandbox.stub(config, 'requireAsync').resolves(ProbeDriver as unknown as DriverClass);
          const appium = new AppiumDriver(args as unknown as ConstructorParameters<typeof AppiumDriver>[0]);
          const warn = sandbox.stub(appium.log, 'warn');
          appium.driverConfig = config;
          appium.configureGlobalFeatures();
          try {
            await appium.createSession({
              alwaysMatch: {
                platformName: 'TestOS',
                'appium:automationName': 'MyAutomation',
                'appium:newCommandTimeout': 0,
              },
              firstMatch: [{}],
            });
            const [driver] = Object.values(appium.sessions);
            assert.ok(driver);
            assert.equal(driver.opts.automationName, 'MyAutomation');
            assert.equal(driver.isFeatureEnabled('foo'), enabled);
            if (enabled) {
              assert.doesNotThrow(() => driver.assertFeatureEnabled('foo'));
            } else {
              assert.throws(() => driver.assertFeatureEnabled('foo'), /foo/);
            }
            const scopeWarnings = warn.args.filter(([message]) => String(message).includes('is an install name'));
            assert.equal(scopeWarnings.length, warning ? 1 : 0);
            if (warning) {
              assert.match(String(scopeWarnings[0][0]), /Use the automationName 'MyAutomation'/);
            }
          } finally {
            await appium.deleteAllSessions();
          }
        });
      }

      it('should not warn when an install name is another installed driver automationName', function () {
        const appium = new AppiumDriver({denyInsecure: ['my-driver:foo']} as ConstructorParameters<
          typeof AppiumDriver
        >[0]);
        const warn = sandbox.stub(appium.log, 'warn');
        (appium as any).driverConfig = {
          installedExtensions: {
            'my-driver': {automationName: 'MyAutomation'},
            other: {automationName: 'MY-DRIVER'},
          },
        };
        appium.configureGlobalFeatures();
        const driver = new BaseDriver();
        appium.configureDriverFeatures(driver, 'my-driver');
        assert.equal(warn.called, false);
        assert.deepStrictEqual(driver.denyInsecure, []);
      });
    });
    describe('getAppiumSessions', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      let sessions: Awaited<ReturnType<InstanceType<typeof AppiumModule.AppiumDriver>['getAppiumSessions']>>;
      before(function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver(SESSION_DISCOVERY_ENABLED);
        appium.configureGlobalFeatures();
      });
      afterEach(async function () {
        for (const session of sessions) {
          await appium.deleteSession(session.id);
        }
        mockFakeDriver.restore();
      });
      it('should return an empty array of sessions', async function () {
        sessions = await appium.getAppiumSessions();
        assert.ok(Array.isArray(sessions));
        assert.strictEqual(sessions.length, 0);
      });
      it('should return sessions created', async function () {
        const caps1 = {
          alwaysMatch: {...W3C_PREFIXED_CAPS, 'appium:cap': 'value'},
        };
        const caps2 = {
          alwaysMatch: {...W3C_PREFIXED_CAPS, 'appium:cap': 'other value'},
        };
        mockFakeDriver
          .expects('createSession')
          .once()
          .returns(['fake-session-id-1', removeAppiumPrefixes(caps1.alwaysMatch as NSCapabilities<Constraints>)]);
        const [session1Id, session1Caps] = (await appium.createSession(caps1 as any)).value!;
        mockFakeDriver
          .expects('createSession')
          .once()
          .returns(['fake-session-id-2', removeAppiumPrefixes(caps2.alwaysMatch as NSCapabilities<Constraints>)]);
        const [session2Id, session2Caps] = (await appium.createSession(caps2 as any)).value!;

        sessions = await appium.getAppiumSessions();
        assert.ok(Array.isArray(sessions));
        assert.strictEqual(sessions.length, 2);
        assert.strictEqual(sessions[0].id, session1Id);
        assert.ok(Object.hasOwn(sessions[0], 'created'));
        assert.deepStrictEqual(removeAppiumPrefixes(caps1.alwaysMatch as NSCapabilities<Constraints>), session1Caps);
        assert.strictEqual(sessions[1].id, session2Id);
        assert.ok(Object.hasOwn(sessions[1], 'created'));
        assert.deepStrictEqual(removeAppiumPrefixes(caps2.alwaysMatch as NSCapabilities<Constraints>), session2Caps);
      });
    });
    describe('getStatus', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      before(function () {
        appium = new AppiumDriver({} as any);
      });
      it('should return a status', async function () {
        const status = await appium.getStatus();
        assert.ok(status.build);
        assert.ok(status.build.version);
      });
    });
    describe('sessionExists', function () {});
    describe('attachUnexpectedShutdownHandler', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      beforeEach(function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver();
      });
      afterEach(async function () {
        await (mockFakeDriver as any).object.deleteSession();
        mockFakeDriver.restore();
        appium.args.defaultCapabilities = {};
      });

      it('should remove session if inner driver unexpectedly exits with an error', async function () {
        const [sessionId] = (await appium.createSession(structuredClone(W3C_CAPS))).value!;
        assert.ok(Object.keys(appium.sessions).includes(sessionId));
        appium.sessions[sessionId].eventEmitter.emit('onUnexpectedShutdown', new Error('Oops'));
        // let event loop spin so rejection is handled
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(!Object.keys(appium.sessions).includes(sessionId));
      });
      it('should remove session if inner driver unexpectedly exits with no error', async function () {
        const [sessionId] = (await appium.createSession(structuredClone(W3C_CAPS))).value!;
        assert.ok(Object.keys(appium.sessions).includes(sessionId));
        appium.sessions[sessionId].eventEmitter.emit('onUnexpectedShutdown');
        // let event loop spin so rejection is handled
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(!Object.keys(appium.sessions).includes(sessionId));
      });
      it('should handle a failed teardown of a session which was shut down unexpectedly', async function () {
        const [sessionId] = (await appium.createSession(structuredClone(W3C_CAPS))).value!;
        const unhandled = sandbox.stub();
        process.on('unhandledRejection', unhandled);
        try {
          const teardown = Promise.reject(new Error('teardown failed'));
          (fakeDriver as any).eventEmitter.emit('onUnexpectedShutdown', new Error('Oops'), teardown);
          await new Promise((resolve) => setImmediate(resolve));
          assert.strictEqual(unhandled.callCount, 0);
          assert.strictEqual(appium.sessions[sessionId], undefined);
        } finally {
          process.off('unhandledRejection', unhandled);
          await fakeDriver.clearNewCommandTimeout();
        }
      });
      it('should wait for a timed out session when the server shuts down', async function () {
        const driver = new FakeDriver();
        const teardown = Promise.withResolvers<void>();
        const deleteSession = sandbox.stub(driver, 'deleteSession').returns(teardown.promise);
        driver.sessionId = SESSION_ID;
        appium.sessions[SESSION_ID] = driver;
        const pluginHook = Promise.withResolvers<void>();
        appium.sessionPlugins[SESSION_ID] = [{onUnexpectedShutdown: () => pluginHook.promise} as any];
        const closeSocket = sandbox.stub();
        appium.bidiSockets[SESSION_ID] = [{close: closeSocket} as unknown as WebSocket];
        appium.attachUnexpectedShutdownHandler(driver, SESSION_ID);
        const unexpectedShutdown = driver.startUnexpectedShutdown(new Error('New Command Timeout expired'));
        assert.strictEqual(appium.sessions[SESSION_ID], undefined);
        let isShutDown = false;
        const shutdown = appium.shutdown().then(() => {
          isShutDown = true;
        });
        try {
          await new Promise((resolve) => setImmediate(resolve));
          assert.strictEqual(isShutDown, false);
          assert.ok(appium.sessionPlugins[SESSION_ID]);
          assert.strictEqual(closeSocket.callCount, 1);
        } finally {
          teardown.resolve();
          pluginHook.resolve();
        }
        await Promise.all([shutdown, unexpectedShutdown]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(deleteSession.callCount, 1);
        assert.strictEqual(appium.sessionPlugins[SESSION_ID], undefined);
      });
      it('should close bidi sockets if the inner driver unexpectedly exits', async function () {
        const [sessionId] = (await appium.createSession(structuredClone(W3C_CAPS))).value!;
        const closed: number[] = [];
        const track = (code?: number) => {
          closed.push(code ?? -1);
        };
        appium.bidiSockets[sessionId] = [{close: track} as WebSocket];
        appium.bidiProxyClients[sessionId] = {close: track} as WebSocket;
        appium.sessions[sessionId].eventEmitter.emit('onUnexpectedShutdown', new Error('Oops'));
        // let event loop spin so rejection is handled
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(closed, [1001, 1000]);
        assert.strictEqual(appium.bidiSockets[sessionId], undefined);
        assert.strictEqual(appium.bidiProxyClients[sessionId], undefined);
        assert.ok(!Object.keys(appium.sessions).includes(sessionId));
      });
    });
    describe('proxied bidi socket', function () {
      let appium: InstanceType<typeof AppiumModule.AppiumDriver>;
      let mockFakeDriver: SinonMock;
      let upstreamServer: WebSocketServer;
      let appiumServer: WebSocketServer;
      let client: WebSocket;
      let upstreamSocket: WebSocket;

      async function listen(): Promise<WebSocketServer> {
        const server = new WebSocketServer({port: 0, host: '127.0.0.1'});
        await new Promise((resolve) => server.once('listening', resolve));
        return server;
      }

      beforeEach(async function () {
        [appium, mockFakeDriver] = getDriverAndFakeDriver();
        const [sessionId] = (await appium.createSession(structuredClone(W3C_CAPS))).value!;
        upstreamServer = await listen();
        (fakeDriver as any)._bidiProxyUrl = `ws://127.0.0.1:${(upstreamServer.address() as AddressInfo).port}`;
        const upstreamConnected = new Promise<WebSocket>((resolve) => upstreamServer.once('connection', resolve));
        appiumServer = await listen();
        appiumServer.on('connection', (ws, req) => appium.onBidiConnection(ws, req));
        client = new WebSocket(`ws://127.0.0.1:${(appiumServer.address() as AddressInfo).port}/bidi/${sessionId}`);
        await new Promise((resolve) => client.once('open', resolve));
        upstreamSocket = await upstreamConnected;
      });
      afterEach(async function () {
        client.terminate();
        await new Promise((resolve) => appiumServer.close(resolve));
        await new Promise((resolve) => upstreamServer.close(resolve));
        await (mockFakeDriver as any).object.deleteSession();
        mockFakeDriver.restore();
      });

      it('should close the upstream socket when the client drops without a close frame', async function () {
        const upstreamClosed = new Promise((resolve) => upstreamSocket.once('close', resolve));
        client.terminate();
        assert.strictEqual(await upstreamClosed, 1011);
      });
      it('should close the client socket when the upstream drops without a close frame', async function () {
        const clientClosed = new Promise((resolve) => client.once('close', resolve));
        upstreamSocket.terminate();
        assert.strictEqual(await clientClosed, 1011);
      });

      for (const {disconnect, commandIds, responseType} of [
        {disconnect: false, commandIds: [1, 2], responseType: 'success'},
        {disconnect: true, commandIds: [1, 2], responseType: 'success'},
        {disconnect: false, commandIds: [1, 1], responseType: 'success'},
        {disconnect: false, commandIds: [1, 1], responseType: 'error'},
        {disconnect: true, commandIds: [1, 1], responseType: 'success'},
      ]) {
        it(`should suspend idle expiry for IDs ${commandIds} until ${disconnect ? 'disconnect' : `all ${responseType} responses arrive`}`, async function () {
          await fakeDriver.clearNewCommandTimeout();
          sandbox.stub(fakeDriver as any, 'stopClock').resolves();
          const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
          try {
            fakeDriver.newCommandTimeoutMs = 1000;
            await fakeDriver.startNewCommandTimeout();
            for (const id of commandIds) {
              const received = new Promise((resolve) => upstreamSocket.once('message', resolve));
              client.send(JSON.stringify({id, method: 'browsingContext.getTree', params: {}}));
              await received;
            }
            await clock.tickAsync(2000);
            assert.notEqual(fakeDriver.sessionId, null);
            const eventReceived = new Promise((resolve) => client.once('message', resolve));
            upstreamSocket.send(JSON.stringify({type: 'event', method: 'log.entryAdded', params: {}}));
            await eventReceived;
            await clock.tickAsync(2000);
            assert.notEqual(fakeDriver.sessionId, null);
            if (disconnect) {
              const closed = new Promise((resolve) => client.once('close', resolve));
              upstreamSocket.close();
              await closed;
            } else {
              for (const [responseIndex, id] of commandIds.toReversed().entries()) {
                const received = new Promise((resolve) => client.once('message', resolve));
                upstreamSocket.send(
                  JSON.stringify(
                    responseType === 'success'
                      ? {id, type: 'success', result: {contexts: []}}
                      : {id, type: 'error', error: 'unknown error', message: 'Test command failed'},
                  ),
                );
                await received;
                if (responseIndex === 0) {
                  await clock.tickAsync(2000);
                  assert.notEqual(fakeDriver.sessionId, null);
                }
              }
            }
            await clock.tickAsync(999);
            assert.notEqual(fakeDriver.sessionId, null);
            await clock.tickAsync(1);
            assert.equal(fakeDriver.sessionId, null);
          } finally {
            await fakeDriver.clearNewCommandTimeout();
            clock.restore();
          }
        });
      }
    });
    describe('createPluginInstances', function () {
      class NoArgsPlugin extends BasePlugin {}
      (NoArgsPlugin as any).baseVersion = '1.0';

      class ArgsPlugin extends BasePlugin {}
      (ArgsPlugin as any).baseVersion = '1.0';

      class ArrayArgPlugin extends BasePlugin {}
      (ArrayArgPlugin as any).baseVersion = '1.0';

      beforeEach(async function () {
        resetSchema();
        // to establish defaults, we need to register a schema for the plugin.
        // note that the `noargs` plugin does not need a schema, because it
        // accepts no arguments.
        await registerSchema(PLUGIN_TYPE, 'args', {
          type: 'object',
          properties: {
            randomArg: {
              type: 'number',
              default: 2000,
            },
          },
        });
        await registerSchema(PLUGIN_TYPE, 'arrayarg', {
          type: 'object',
          properties: {
            arr: {
              type: 'array',
              default: [],
            },
          },
        });
        await finalizeSchema();
      });

      describe('when args are not present', function () {
        it('the `cliArgs` prop should be an empty object', function () {
          const appium = new AppiumDriver({} as any);
          setPluginClassesForTest(
            appium,
            new Map<any, string>([
              [NoArgsPlugin, 'noargs'],
              [ArgsPlugin, 'args'],
            ]),
          );
          for (const plugin of appium.createPluginInstances()) {
            assert.deepStrictEqual(plugin.cliArgs, {});
          }
        });
      });

      describe('when args are equal to the schema defaults', function () {
        it('the `cliArgs` prop should contain the schema defaults', function () {
          const appium = new AppiumDriver({plugin: {args: {randomArg: 2000}}} as any);
          setPluginClassesForTest(
            appium,
            new Map<any, string>([
              [NoArgsPlugin, 'noargs'],
              [ArgsPlugin, 'args'],
            ]),
          );
          const [noargs, args] = appium.createPluginInstances();
          assert.deepStrictEqual(noargs.cliArgs, {});
          assert.deepStrictEqual(args.cliArgs, {randomArg: 2000});
        });

        describe('when the default is an "object"', function () {
          it('the `cliArgs` prop should contain the schema defaults', function () {
            const appium = new AppiumDriver({plugin: {arrayarg: {arr: []}}} as any);
            setPluginClassesForTest(
              appium,
              new Map<any, string>([
                [NoArgsPlugin, 'noargs'],
                [ArgsPlugin, 'args'],
                [ArrayArgPlugin, 'arrayarg'],
              ]),
            );
            const [noargs, args, arrayarg] = appium.createPluginInstances();
            assert.deepStrictEqual(noargs.cliArgs, {});
            assert.deepStrictEqual(args.cliArgs, {});
            assert.deepStrictEqual(arrayarg.cliArgs, {arr: []});
          });
        });
      });

      describe('when args are not equal to the schema defaults', function () {
        it('should add cliArgs to the plugin', function () {
          const appium = new AppiumDriver({plugin: {args: {randomArg: 1234}}} as any);
          setPluginClassesForTest(appium, new Map<any, string>([[ArgsPlugin, 'args']]));
          const plugin = appium.createPluginInstances()[0] as BasePlugin;
          assert.deepStrictEqual(plugin.cliArgs, {randomArg: 1234});
        });
      });
    });

    describe('pluginsForSession', function () {
      it('should cache plugin instances per existing session', function () {
        const appium = new AppiumDriver({} as any);
        const fakeDriver = new FakeDriver();
        (appium as any).sessions[SESSION_ID] = fakeDriver;

        const createPluginInstancesSpy = sandbox.spy(appium, 'createPluginInstances');
        const firstPlugins = appium.pluginsForSession(SESSION_ID);
        const secondPlugins = appium.pluginsForSession(SESSION_ID);

        assert.strictEqual(firstPlugins, secondPlugins);
        assert.strictEqual(appium.sessionPlugins[SESSION_ID], firstPlugins);
        assert.strictEqual(createPluginInstancesSpy.calledOnce, true);
      });
    });
  });
});
