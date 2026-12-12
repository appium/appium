import assert from 'node:assert/strict';
import path from 'node:path';
import {it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {BaseDriver} from '@appium/base-driver';
import {FakeDriver} from '@appium/fake-driver';
import {fs, tempDir} from '@appium/support';
import type {AppiumServer, DriverClass, UpdateServerCallback} from '@appium/types';

import {getExtraMethodMap, getServerUpdaters} from '../../lib/bootstrap/main-helpers.js';
import {DriverConfig} from '../../lib/extension/driver-config.js';
import {loadActiveDrivers} from '../../lib/extension/index.js';
import {Manifest} from '../../lib/extension/manifest/index.js';
import {main} from '../../lib/main.js';
import type {MainArgs} from '../../types/index.js';
import * as namedModule from '../fixtures/named-driver.js';

it('should keep the explicit empty driver selection instead of taking it from the config file', async function (t) {
  const appiumHome = await tempDir.openDir();
  const servers: AppiumServer[] = [];
  const original = new Map(['SIGINT', 'SIGTERM'].map((signal) => [signal, new Set(process.listeners(signal))]));
  t.after(async function () {
    for (const server of servers) {
      await server.close();
    }
    for (const [signal, listeners] of original) {
      for (const listener of process.listeners(signal)) {
        if (!listeners.has(listener)) {
          process.removeListener(signal, listener);
        }
      }
    }
    await fs.rimraf(appiumHome);
  });
  const installed = path.join(appiumHome, 'node_modules', '@appium', 'fake-driver');
  const source = path.dirname(fileURLToPath(import.meta.resolve('@appium/fake-driver/package.json')));
  await fs.mkdir(path.dirname(installed), {recursive: true});
  await fs.symlink(source, installed, 'junction');
  await fs.writeFile(
    path.join(appiumHome, 'package.json'),
    JSON.stringify({dependencies: {'@appium/fake-driver': '*'}}),
  );
  const configFile = path.join(appiumHome, 'appium.json');
  await fs.writeFile(configFile, JSON.stringify({server: {'use-drivers': ['fake']}}));
  const received: string[][] = [];
  const hook: UpdateServerCallback = async (_app, _server, args) => {
    received.push([...(args.useDrivers ?? [])]);
  };
  // Stub the installed driver's hook only; load config and start actual servers.
  t.mock.method(FakeDriver, 'updateServer', hook);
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

it('should keep driver input order after mixed selection, shadowing and deduplication', async function (t) {
  const base = BaseDriver as unknown as DriverClass;
  class ADriver extends base {
    static automationName = 'A';
    static override updateServer: UpdateServerCallback = async () => {};
    static override newMethodMap = {'/mixed-order': {GET: {command: 'getA'}}};
  }
  class BDriver extends base {
    static automationName = 'B';
    static override updateServer: UpdateServerCallback = async () => {};
    static override newMethodMap = {'/mixed-order': {GET: {command: 'getB'}}};
  }
  const config = DriverConfig.create(Manifest.getInstance('mixed-order')).createServerConfig();
  t.mock.getter(config, 'installedExtensions', () => {
    return {
      a: {automationName: 'A'},
      b: {automationName: 'B'},
    } as unknown as typeof config.installedExtensions;
  });
  t.mock.method(config, 'requireAsync', async (name: string) => (name === 'a' ? ADriver : BDriver));
  for (const selections of [
    ['a', 'b'],
    ['a', BDriver],
    ['b', 'a', BDriver, BDriver],
  ] as const) {
    const drivers = await loadActiveDrivers(config, 1, selections);
    assert.deepEqual([...drivers.values()], ['a', 'b']);
    assert.deepEqual(getServerUpdaters(drivers, new Map()), [ADriver.updateServer, BDriver.updateServer]);
    assert.equal(getExtraMethodMap(drivers, new Map())['/mixed-order'].GET?.command, 'getB');
  }
});

it('should accept a named-only driver namespace in separately annotated MainArgs', async function (t) {
  const appiumHome = await tempDir.openDir();
  t.after(() => fs.rimraf(appiumHome));
  const original = new Map(['SIGINT', 'SIGTERM'].map((signal) => [signal, new Set(process.listeners(signal))]));
  const opts: MainArgs = {
    appiumHome,
    address: '127.0.0.1',
    port: 0,
    loglevel: 'error',
    throwInsteadOfExit: true,
    useDrivers: [namedModule],
  };
  const server = await main(opts);
  assert.ok(server);
  t.after(async function () {
    await server.close();
    for (const [signal, listeners] of original) {
      for (const listener of process.listeners(signal)) {
        if (!listeners.has(listener)) {
          process.removeListener(signal, listener);
        }
      }
    }
  });
});
