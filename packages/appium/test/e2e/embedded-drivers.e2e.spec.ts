import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {it, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';

import {BaseDriver} from '@appium/base-driver';
import * as fakeDriver from '@appium/fake-driver';
import fakeDriverPkg from '@appium/fake-driver/package.json' with {type: 'json'};
import {fs, tempDir} from '@appium/support';
import type {AppiumServer, DriverClass, InitialOpts, ServerArgs, UpdateServerCallback} from '@appium/types';

import {log} from '../../lib/logger.js';
import {init, main} from '../../lib/main.js';
import type {MainArgs} from '../../types/index.js';

async function setupServerTest(t: TestContext) {
  const appiumHome = await tempDir.openDir();
  const servers: AppiumServer[] = [];
  const signalListeners = new Map(
    (['SIGINT', 'SIGTERM'] as const).map((signal) => [signal, new Set(process.listeners(signal))]),
  );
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

async function startEmbeddedServers(t: TestContext) {
  const {appiumHome, servers} = await setupServerTest(t);
  await installFakeDriver(appiumHome);

  const TestDriver = BaseDriver as unknown as DriverClass;
  const hookArgs: Partial<ServerArgs>[] = [];
  class FirstDriver extends TestDriver {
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
  class SecondDriver extends FirstDriver {}

  for (const [driver, automationName, driverName] of [
    [FirstDriver, 'First', 'first-test'],
    [SecondDriver, 'Second', 'second-test'],
  ] as const) {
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
        {
          driver: externalDriver,
          packageJson: {
            name: driverName,
            version: '1.0.0',
            appium: {driverName, automationName, mainClass: driver.name, platformNames: ['TestOS']},
          },
        },
      ],
      relaxedSecurityEnabled: true,
      denyInsecure: [`${automationName}:foo`],
      loglevel: 'error',
      throwInsteadOfExit: true,
    });
    servers.push(server);
  }
  return {appiumHome, servers, hookArgs};
}

async function createSession(url: string, automationName: string, platformName = 'TestOS') {
  return await fetch(`${url}/session`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          platformName,
          'appium:automationName': automationName,
          'appium:newCommandTimeout': 0,
        },
      },
    }),
  });
}

it('should use normalized selected driver names in server hooks and startup logs', async function (t) {
  const info = t.mock.method(log, 'info');
  const {hookArgs} = await startEmbeddedServers(t);
  assert.deepEqual(
    hookArgs.map((args) => args.useDrivers),
    [['first-test'], ['second-test']],
  );
  const startupMessages = info.mock.calls.map(({arguments: [message]}) => String(message));
  assert.ok(startupMessages.includes("  - first-test (embedded, automationName 'First')"));
  assert.ok(startupMessages.includes("  - second-test (embedded, automationName 'Second')"));
  assert.ok(!startupMessages.some((message) => message.startsWith('  - fake@')));
});

it('should keep embedded drivers out of init() for the shared Appium home', async function (t) {
  const {appiumHome} = await startEmbeddedServers(t);
  const initialized = await init({appiumHome, address: '127.0.0.1', loglevel: 'error', throwInsteadOfExit: true});
  const parsedNames: string[] = initialized.parsedArgs.useDrivers;
  assert.deepEqual(parsedNames, []);
  assert.equal('driverEntries' in initialized, false);
  assert.equal('appiumHomeSourceName' in initialized, false);
  assert.equal('driverMatcher' in initialized.appiumDriver, false);
  assert.equal(initialized.appiumDriver.driverConfig, initialized.driverConfig);
  assert.ok(initialized.driverConfig.installedExtensions.fake);
  await assert.rejects(initialized.driverConfig.findMatchingDriver({automationName: 'First', platformName: 'TestOS'}));
});

it('should route sessions and scope insecure features to the selected driver on each server', async function (t) {
  const {servers} = await startEmbeddedServers(t);
  for (const [index, server] of servers.entries()) {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const status = await fetch(`${url}/status`);
    assert.equal(status.status, 200);
    const created = await createSession(url, index ? 'Second' : 'First');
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
    } finally {
      await fetch(`${url}/session/${sessionId}`, {method: 'DELETE'});
    }
  }
});

it('should reject drivers belonging to another server or outside the selected drivers', async function (t) {
  const {servers} = await startEmbeddedServers(t);
  for (const [index, server] of servers.entries()) {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const unsupported = await createSession(url, index ? 'First' : 'Second');
    assert.equal(unsupported.status, 500);
    const inactive = await createSession(url, 'Fake', 'Fake');
    assert.equal(inactive.status, 500);
    assert.equal(((await inactive.json()) as {value: {error: string}}).value.error, 'session not created');
  }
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
  // JavaScript callers can pass null for the default installed-driver selection.
  const nullServer = await main({...common, useDrivers: null} as unknown as MainArgs);
  assert.ok(nullServer);
  servers.push(nullServer);
  assert.deepEqual(received, [['fake'], [], []]);
});

it('should use the programmatic embedded list instead of drivers from the config file', async function (t) {
  const {appiumHome, servers} = await setupServerTest(t);
  await installFakeDriver(appiumHome);
  const configFile = path.join(appiumHome, 'appium.json');
  await fs.writeFile(configFile, JSON.stringify({server: {'use-drivers': ['fake']}}));
  const hook = t.mock.method(fakeDriver.FakeDriver, 'updateServer', async () => {});
  class ImportedDriver extends (BaseDriver as unknown as DriverClass) {}
  const server = await main({
    appiumHome,
    configFile,
    address: '127.0.0.1',
    port: 0,
    loglevel: 'error',
    throwInsteadOfExit: true,
    useDrivers: [
      {
        driver: ImportedDriver,
        packageJson: {
          name: 'imported-driver',
          version: '1.0.0',
          appium: {
            driverName: 'imported',
            automationName: 'Imported',
            mainClass: 'ImportedDriver',
            platformNames: ['TestOS'],
          },
        },
      },
    ],
  });
  servers.push(server);
  assert.equal(hook.mock.callCount(), 0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const inactive = await createSession(url, 'Fake', 'Fake');
  assert.equal(inactive.status, 500);
  assert.equal(((await inactive.json()) as {value: {error: string}}).value.error, 'session not created');
});

it('should accept a named-only driver namespace in separately annotated MainArgs', async function (t) {
  const {appiumHome, servers} = await setupServerTest(t);
  const opts: MainArgs = {
    appiumHome,
    address: '127.0.0.1',
    port: 0,
    loglevel: 'error',
    throwInsteadOfExit: true,
    useDrivers: [{driver: fakeDriver, packageJson: fakeDriverPkg}],
  };
  const server = await main(opts);
  assert.ok(server);
  servers.push(server);
});
