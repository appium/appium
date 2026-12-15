import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import {BaseDriver, errors} from '@appium/base-driver';
import type {DriverClass, UpdateServerCallback} from '@appium/types';

import {getExtraMethodMap, getServerUpdaters} from '../../../lib/bootstrap/main-helpers.js';
import {DriverConfig} from '../../../lib/extension/driver-config.js';
import {loadActiveDrivers} from '../../../lib/extension/index.js';
import {Manifest} from '../../../lib/extension/manifest/index.js';
import {log} from '../../../lib/logger.js';

const TestDriver = BaseDriver as unknown as DriverClass;

function entry(driver: object, appium: Record<string, unknown> = {}) {
  return {
    driver,
    packageJson: {
      name: 'test-driver',
      version: '1.2.3',
      appium: {
        driverName: 'example',
        automationName: 'Example',
        platformNames: ['iOS', 'tvOS', 'watchOS'],
        mainClass: 'ExampleDriver',
        ...appium,
      },
    },
  };
}

describe('embedded driver selection', function () {
  const shared = DriverConfig.create(Manifest.getInstance('embedded-driver-spec'));
  let driverConfig: DriverConfig;

  beforeEach(function () {
    driverConfig = shared.createServerConfig();
  });

  it('should use the driver manifest, not the class name or static fields', async function () {
    class AndroidUiautomator2Driver extends TestDriver {
      static automationName = 'NotTheAutomationName';
      static platformNames = ['iOS'];
    }
    const android = entry(AndroidUiautomator2Driver, {
      driverName: 'android-uia2',
      automationName: 'UiAutomator2',
      mainClass: 'AndroidUiautomator2Driver',
      platformNames: ['Android'],
    });
    const drivers = await loadActiveDrivers(driverConfig, 1, [android]);
    assert.deepEqual([...drivers], [[AndroidUiautomator2Driver, 'android-uia2']]);
    assert.deepEqual(driverConfig.getAutomationNames(), {'android-uia2': 'UiAutomator2'});
    assert.deepEqual(await driverConfig.findMatchingDriver({automationName: 'uiautomator2', platformName: 'ANDROID'}), {
      driver: AndroidUiautomator2Driver,
      version: '1.2.3',
      driverName: 'android-uia2',
    });
    await assert.rejects(
      driverConfig.findMatchingDriver({automationName: 'UiAutomator2', platformName: 'iOS'}),
      (err) => {
        assert.ok(err instanceof errors.SessionNotCreatedError);
        assert.match(err.message, /platformName 'iOS'/);
        assert.doesNotMatch(err.message, /driver list --installed/);
        return true;
      },
    );
  });

  it('should select mainClass among multiple exports and support every declared platform', async function () {
    class ExampleDriver extends TestDriver {}
    class OtherDriver extends TestDriver {}
    const imported = entry({default: OtherDriver, OtherDriver, ExampleDriver});
    const drivers = await loadActiveDrivers(driverConfig, 1, [imported]);
    assert.deepEqual([...drivers], [[ExampleDriver, 'example']]);
    assert.deepEqual(driverConfig.manifest.getExtensionData('driver'), {});
    assert.equal(
      (await driverConfig.findMatchingDriver({automationName: 'Example', platformName: 'watchOS'})).driver,
      ExampleDriver,
    );
  });

  it('should reject a missing or invalid mainClass export without guessing another class', function () {
    for (const driver of [{default: TestDriver}, {ExampleDriver: class {}}, {}, undefined]) {
      assert.throws(() => driverConfig.addEmbeddedDriver({...entry(TestDriver), driver}), {
        name: 'TypeError',
        message: /module exporting 'ExampleDriver'/,
      });
    }
  });

  it('should require the driver package.json, including for bare classes and namespaces', function () {
    for (const value of [TestDriver, {ExampleDriver: TestDriver}, {driver: TestDriver, automationName: 'Fallback'}]) {
      assert.throws(() => driverConfig.addEmbeddedDriver(value), {name: 'TypeError', message: /packageJson/});
    }
  });

  it('should reject invalid package and appium metadata with TypeError', function () {
    const {packageJson} = entry(TestDriver);
    for (const [overrides, message] of [
      [{version: 1}, /version/],
      [{name: undefined}, /name/],
      [{appium: undefined}, /driverName/],
    ] as const) {
      assert.throws(
        () => driverConfig.addEmbeddedDriver({driver: TestDriver, packageJson: {...packageJson, ...overrides}}),
        {name: 'TypeError', message},
      );
    }
    for (const [metadata, message] of [
      [{driverName: '  '}, /driverName/],
      [{driverName: 42}, /driverName/],
      [{mainClass: undefined}, /mainClass/],
      [{automationName: null}, /automationName/],
      [{automationName: ''}, /automationName/],
      [{platformNames: []}, /platformNames/],
      [{platformNames: ['iOS', 42]}, /platformName/],
      [{platformNames: [' ']}, /platformName/],
    ] as const) {
      assert.throws(() => driverConfig.addEmbeddedDriver(entry(TestDriver, metadata)), {name: 'TypeError', message});
    }
    assert.deepEqual(driverConfig.getAutomationNames(), {});
  });

  it('should reject two drivers claiming the same automation name or driver name', async function () {
    class OtherDriver extends TestDriver {}
    const first = entry(TestDriver);
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [first, entry(OtherDriver, {automationName: 'EXAMPLE'})]),
      /Multiple embedded drivers claim automationName/,
    );
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [first, entry(OtherDriver, {automationName: 'Other'})]),
      /Multiple embedded drivers claim driverName/,
    );
  });

  it('should reject conflicting names or supported platforms for one driver', async function () {
    const first = entry(TestDriver);
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [first, entry(TestDriver, {driverName: 'other'})]),
      /Multiple embedded drivers/,
    );
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [first, entry(TestDriver, {platformNames: ['Android']})]),
      /Conflicting platformNames/,
    );
  });

  it('should reject an embedded name that conflicts with installed metadata', function (t) {
    const installed = {example: {automationName: 'Other'}} as unknown as typeof driverConfig.installedExtensions;
    t.mock.getter(driverConfig, 'installedExtensions', () => installed);
    assert.throws(() => driverConfig.addEmbeddedDriver(entry(TestDriver)), {
      name: 'TypeError',
      message: /both use the name 'example' for different automation names/,
    });
    assert.deepEqual(driverConfig.getAutomationNames(), {example: 'Other'});
  });

  it('should preserve a manifest name that is also an object property', function () {
    driverConfig.addEmbeddedDriver(entry(TestDriver, {driverName: '__proto__'}));
    assert.deepEqual(driverConfig.getAutomationNames(), {['__proto__']: 'Example'});
  });

  it('should activate an equivalent repeated entry only once', async function () {
    const first = entry(TestDriver);
    const second = entry({ExampleDriver: TestDriver}, {platformNames: ['TVOS', 'ios', 'iOS', 'watchOS']});
    const drivers = await loadActiveDrivers(driverConfig, 1, [first, second]);
    assert.deepEqual([...drivers], [[TestDriver, 'example']]);
  });

  it('should keep driver input order after mixed selection, shadowing and deduplication', async function (t) {
    class ADriver extends TestDriver {
      static automationName = 'A';
      static override updateServer: UpdateServerCallback = async () => {};
      static override newMethodMap = {'/mixed-order': {GET: {command: 'getA'}}};
    }
    class BDriver extends TestDriver {
      static automationName = 'B';
      static override updateServer: UpdateServerCallback = async () => {};
      static override newMethodMap = {'/mixed-order': {GET: {command: 'getB'}}};
    }
    const warn = t.mock.method(log, 'warn');
    const installed = {
      a: {automationName: 'A'},
      b: {automationName: 'B'},
    } as unknown as typeof driverConfig.installedExtensions;
    const importedB = entry(BDriver, {driverName: 'b', automationName: 'B', mainClass: 'BDriver'});
    for (const selections of [
      ['a', 'b'],
      ['a', importedB],
      ['b', 'a', importedB, importedB],
    ] as const) {
      const config = shared.createServerConfig();
      t.mock.getter(config, 'installedExtensions', () => installed);
      t.mock.method(config, 'requireAsync', async (name: string) => (name === 'a' ? ADriver : BDriver));
      const drivers = await loadActiveDrivers(config, 1, selections);
      assert.deepEqual([...drivers.values()], ['a', 'b']);
      assert.deepEqual(getServerUpdaters(drivers, new Map()), [ADriver.updateServer, BDriver.updateServer]);
      assert.equal(getExtraMethodMap(drivers, new Map())['/mixed-order'].GET?.command, 'getB');
    }
    assert.equal(warn.mock.callCount(), 1);
    assert.match(
      String(warn.mock.calls[0].arguments[0]),
      /installed driver 'b'.*embedded driver 'b'.*takes precedence/,
    );
  });
});
