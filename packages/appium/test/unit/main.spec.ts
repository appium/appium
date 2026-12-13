import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {it, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';

import {BaseDriver} from '@appium/base-driver';
import * as fakeDriver from '@appium/fake-driver';
import {fs, tempDir} from '@appium/support';
import type {AppiumServer, DriverClass, InitialOpts, ServerArgs, UpdateServerCallback} from '@appium/types';

import {log} from '../../lib/logger.js';
import {init, main} from '../../lib/main.js';
import type {MainArgs} from '../../types/index.js';

async function setupServerTest(t: TestContext) {
  const appiumHome = await tempDir.openDir();
  const servers: AppiumServer[] = [];
  const signalListeners = new Map(['SIGINT', 'SIGTERM'].map((signal) => [signal, new Set(process.listeners(signal))]));
  t.after(async function () {
    try {
      await Promise.all(servers.map((server) => server.close()));
    } finally {
      for (const [signal, original] of signalListeners) {
        for (const listener of process.listeners(signal)) {
          if (!original.has(listener)) {
            process.removeListener(signal, listener);
          }
        }
      }
      await fs.rimraf(appiumHome);
    }
  });
  return {appiumHome, servers};
}

async function installFakeDriver(appiumHome: string) {
  const installed = path.join(appiumHome, 'node_modules', '@appium', 'fake-driver');
  const fakeDriverRoot = path.dirname(fileURLToPath(import.meta.resolve('@appium/fake-driver/package.json')));
  await fs.mkdir(path.dirname(installed), {recursive: true});
  await fs.symlink(fakeDriverRoot, installed, 'junction');
  await fs.writeFile(
    path.join(appiumHome, 'package.json'),
    JSON.stringify({dependencies: {'@appium/fake-driver': '*'}}),
  );
}

it('should isolate embedded main selections and pass normalized names to real server hooks', async function (t) {
  const {appiumHome, servers} = await setupServerTest(t);
  await installFakeDriver(appiumHome);

  const TestDriver = BaseDriver as unknown as DriverClass;
  const hookArgs: Partial<ServerArgs>[] = [];
  const info = t.mock.method(log, 'info');
  class FirstDriver extends TestDriver {
    static automationName = 'First';
    static platformNames = ['TestOS'];
    static override updateServer: UpdateServerCallback = async (_app, _server, args) => {
      hookArgs.push(args);
    };
    constructor(opts: InitialOpts) {
      super(opts, true);
    }
    async execute(): Promise<boolean> {
      return this.isFeatureEnabled('foo');
    }
  }
  class SecondDriver extends FirstDriver {
    static override automationName = 'Original';
    static override platformNames = ['OtherOS'];
  }

  for (const driver of [FirstDriver, SecondDriver]) {
    // A driver built with an earlier Appium release can have a different opts type.
    const externalDriver: new (opts: InitialOpts) => {
      opts: Pick<InitialOpts, 'port'>;
      createSession: InstanceType<typeof TestDriver>['createSession'];
    } = driver;
    const server = await main({
      appiumHome,
      address: '127.0.0.1',
      port: 0,
      useDrivers: [
        driver === FirstDriver
          ? externalDriver
          : {driver: externalDriver, automationName: 'Second', platformNames: ['TestOS']},
      ],
      relaxedSecurityEnabled: true,
      denyInsecure: [driver === FirstDriver ? 'First:foo' : 'Second:foo'],
      loglevel: 'error',
      throwInsteadOfExit: true,
    });
    servers.push(server);
  }
  assert.deepEqual(
    hookArgs.map((args) => args.useDrivers),
    [['first'], ['second']],
  );
  const startupMessages = info.mock.calls.map(({arguments: [message]}) => String(message));
  assert.ok(startupMessages.includes("  - first (embedded, automationName 'First')"));
  assert.ok(startupMessages.includes("  - second (embedded, automationName 'Second')"));
  assert.ok(!startupMessages.some((message) => message.startsWith('  - fake@')));

  const initialized = await init({appiumHome, address: '127.0.0.1', loglevel: 'error', throwInsteadOfExit: true});
  const parsedNames: string[] = initialized.parsedArgs.useDrivers;
  assert.deepEqual(parsedNames, []);
  assert.ok(initialized.driverConfig.installedExtensions.fake);
  await assert.rejects(initialized.driverConfig.findMatchingDriver({automationName: 'First', platformName: 'TestOS'}));

  for (const [index, server] of servers.entries()) {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const status = await fetch(`${url}/status`);
    assert.equal(status.status, 200);
    const created = await fetch(`${url}/session`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({
        capabilities: {
          alwaysMatch: {
            platformName: 'TestOS',
            'appium:automationName': index ? 'Second' : 'First',
            'appium:newCommandTimeout': 0,
          },
        },
      }),
    });
    assert.equal(created.status, 200);
    const {
      value: {sessionId},
    } = (await created.json()) as {value: {sessionId: string}};
    try {
      const executed = await fetch(`${url}/session/${sessionId}/execute/sync`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({script: 'feature', args: []}),
      });
      assert.equal(executed.status, 200);
      assert.equal(((await executed.json()) as {value: boolean}).value, false);
      const unsupported = await fetch(`${url}/session`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          capabilities: {alwaysMatch: {platformName: 'TestOS', 'appium:automationName': index ? 'First' : 'Second'}},
        }),
      });
      assert.equal(unsupported.status, 500);
      const inactive = await fetch(`${url}/session`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          capabilities: {alwaysMatch: {platformName: 'Fake', 'appium:automationName': 'Fake'}},
        }),
      });
      assert.equal(inactive.status, 500);
      assert.equal(((await inactive.json()) as {value: {error: string}}).value.error, 'session not created');
    } finally {
      await fetch(`${url}/session/${sessionId}`, {method: 'DELETE'});
    }
  }
});

it('should reject a programmatic driver module with no driver export', async function (t) {
  const appiumHome = await tempDir.openDir();
  t.after(() => fs.rimraf(appiumHome));
  await assert.rejects(
    main({
      appiumHome,
      loglevel: 'error',
      throwInsteadOfExit: true,
      // @ts-expect-error A driver module must export an Appium driver constructor.
      useDrivers: [{}],
    }),
    /must expose exactly one Appium driver class; found 0/,
  );
});

it('should keep the explicit empty driver selection instead of taking it from the config file', async function (t) {
  const {appiumHome, servers} = await setupServerTest(t);
  await installFakeDriver(appiumHome);
  const configFile = path.join(appiumHome, 'appium.json');
  await fs.writeFile(configFile, JSON.stringify({server: {'use-drivers': ['fake']}}));
  const received: string[][] = [];
  const hook: UpdateServerCallback = async (_app, _server, args) => {
    received.push([...(args.useDrivers ?? [])]);
  };
  // Stub the installed driver's hook only; load config and start actual servers.
  t.mock.method(fakeDriver.FakeDriver, 'updateServer', hook);
  const common: MainArgs = {
    appiumHome,
    configFile,
    address: '127.0.0.1',
    port: 0,
    loglevel: 'error',
    throwInsteadOfExit: true,
  };
  const defaultServer = await main(common);
  assert.ok(defaultServer);
  servers.push(defaultServer);
  const emptyServer = await main({...common, useDrivers: []});
  assert.ok(emptyServer);
  servers.push(emptyServer);
  assert.deepEqual(received, [['fake'], []]);
});

it('should accept a named-only driver namespace in separately annotated MainArgs', async function (t) {
  const {appiumHome, servers} = await setupServerTest(t);
  const opts: MainArgs = {
    appiumHome,
    address: '127.0.0.1',
    port: 0,
    loglevel: 'error',
    throwInsteadOfExit: true,
    useDrivers: [fakeDriver],
  };
  const server = await main(opts);
  assert.ok(server);
  servers.push(server);
});
