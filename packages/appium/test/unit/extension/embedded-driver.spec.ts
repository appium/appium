import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {BaseDriver, errors} from '@appium/base-driver';
import type {DriverClass, UpdateServerCallback} from '@appium/types';

import {getExtraMethodMap, getServerUpdaters} from '../../../lib/bootstrap/main-helpers.js';
import {DriverConfig} from '../../../lib/extension/driver-config.js';
import {describeEmbeddedDriver} from '../../../lib/extension/embedded-driver.js';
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
  const driverConfig = DriverConfig.create(Manifest.getInstance('embedded-driver-spec'));

  it('should warn only for an incompatible Appium peer range', async function (t) {
    const warn = t.mock.method(log, 'warn');
    const android = entry(TestDriver);
    for (const appium of ['*', '<0.0.1']) {
      const packageJson = {...android.packageJson, peerDependencies: {appium}};
      const selected = await loadActiveDrivers(driverConfig, 1, [{...android, packageJson}]);
      assert.deepEqual(selected.hookNames, ['example']);
    }
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), /example.*requires Appium <0.0.1/);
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
    const {classes: drivers, matcher} = await loadActiveDrivers(driverConfig, 1, [android]);
    assert.deepEqual(driverConfig.automationNames, {});
    const empty = await loadActiveDrivers(driverConfig, 1, []);
    assert.deepEqual(empty.hookNames, []);
    await assert.rejects(empty.matcher.findMatchingDriver({automationName: 'UiAutomator2', platformName: 'Android'}));
    assert.deepEqual([...drivers], [[AndroidUiautomator2Driver, 'android-uia2']]);
    assert.deepEqual(matcher.automationNames, {'android-uia2': 'UiAutomator2'});
    assert.deepEqual(await matcher.findMatchingDriver({automationName: 'uiautomator2', platformName: 'ANDROID'}), {
      driver: AndroidUiautomator2Driver,
      version: '1.2.3',
      driverName: 'android-uia2',
    });
    await assert.rejects(matcher.findMatchingDriver({automationName: 'UiAutomator2', platformName: 'iOS'}), (err) => {
      assert.ok(err instanceof errors.SessionNotCreatedError);
      assert.match(err.message, /platformName 'iOS'/);
      assert.doesNotMatch(err.message, /driver list --installed/);
      return true;
    });
  });

  it('should select mainClass among multiple exports and support every declared platform', async function () {
    class ExampleDriver extends TestDriver {}
    class OtherDriver extends TestDriver {}
    const imported = entry({default: OtherDriver, OtherDriver, ExampleDriver});
    const {classes: drivers, matcher} = await loadActiveDrivers(driverConfig, 1, [imported]);
    assert.deepEqual([...drivers], [[ExampleDriver, 'example']]);
    assert.deepEqual(driverConfig.manifest.getExtensionData('driver'), {});
    assert.equal(
      (await matcher.findMatchingDriver({automationName: 'Example', platformName: 'watchOS'})).driver,
      ExampleDriver,
    );
  });

  it('should reject a missing or invalid mainClass export without guessing another class', function () {
    for (const driver of [{default: TestDriver}, {ExampleDriver: class {}}, {}, undefined]) {
      assert.throws(() => describeEmbeddedDriver({...entry(TestDriver), driver}), {
        name: 'TypeError',
        message: /module exporting 'ExampleDriver'/,
      });
    }
  });

  it('should require the driver package.json, including for bare classes and namespaces', function () {
    for (const value of [TestDriver, {ExampleDriver: TestDriver}, {driver: TestDriver, automationName: 'Fallback'}]) {
      assert.throws(() => describeEmbeddedDriver(value), {name: 'TypeError', message: /packageJson/});
    }
  });

  it('should reject invalid package and appium metadata with TypeError', function () {
    const {packageJson} = entry(TestDriver);
    for (const [overrides, message] of [
      [{version: 1}, /version/],
      [{name: undefined}, /name/],
      [{appium: undefined}, /driverName/],
    ] as const) {
      assert.throws(() => describeEmbeddedDriver({driver: TestDriver, packageJson: {...packageJson, ...overrides}}), {
        name: 'TypeError',
        message,
      });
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
      assert.throws(() => describeEmbeddedDriver(entry(TestDriver, metadata)), {name: 'TypeError', message});
    }
    assert.deepEqual(driverConfig.automationNames, {});
  });

  it('should require plain objects for both package metadata and its appium section', function () {
    const {driver, packageJson} = entry(TestDriver);
    class Metadata {}
    for (const target of [[], new Metadata()]) {
      const metadata = Object.assign(target, packageJson);
      assert.throws(() => describeEmbeddedDriver({driver, packageJson: metadata}), TypeError);
    }
    const invalid = {...packageJson, appium: Object.assign([], packageJson.appium)};
    assert.throws(() => describeEmbeddedDriver({driver, packageJson: invalid}), TypeError);
    const plain = Object.assign(Object.create(null), packageJson);
    assert.equal(describeEmbeddedDriver({driver, packageJson: plain}).driver, driver);
  });

  it('should report invalid embedded metadata with its value and no installed manifest reference', function () {
    for (const [metadata, field] of [
      [{mainClass: 42}, /appium\.mainClass.*42/],
      [{automationName: undefined}, /automationName \(received: undefined\)/],
      [{platformNames: ['iOS', 42]}, /platformName.*42/],
    ] as const) {
      assert.throws(
        () => describeEmbeddedDriver(entry(TestDriver, metadata)),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(err.message, field);
          assert.doesNotMatch(err.message, /extensions\.yaml/);
          return true;
        },
      );
    }
  });

  it('should preserve installed-only session matching and restrict embedded selections to active drivers', async function (t) {
    class A extends TestDriver {}
    class B extends TestDriver {}
    const installed = {
      a: {automationName: 'A', platformNames: ['iOS'], version: '1.0.0', installPath: '/unused'},
      b: {automationName: 'B', platformNames: ['iOS'], version: '1.0.0', installPath: '/unused'},
    } as unknown as typeof driverConfig.installedExtensions;
    t.mock.getter(driverConfig, 'installedExtensions', () => installed);
    t.mock.method(driverConfig, 'requireAsync', async (name: string) => (name === 'a' ? A : B));
    const caps = {automationName: 'B', platformName: 'iOS'};
    const named = await loadActiveDrivers(driverConfig, 1, ['a']);
    assert.deepEqual(named.hookNames, ['a']);
    const fromNull = await loadActiveDrivers(driverConfig, 1, null);
    assert.deepEqual(fromNull.hookNames, []);
    assert.deepEqual([...fromNull.classes.values()], ['a', 'b']);
    assert.equal((await named.matcher.findMatchingDriver(caps)).driver, B);
    const mixed = await loadActiveDrivers(driverConfig, 1, ['a', entry(TestDriver)]);
    assert.deepEqual(mixed.hookNames, ['a', 'example']);
    await assert.rejects(mixed.matcher.findMatchingDriver(caps), /active drivers/);
    for (const {matcher} of [named, mixed]) {
      await assert.rejects(matcher.findMatchingDriver({platformName: 'iOS'}), /include an automationName/);
      await assert.rejects(matcher.findMatchingDriver({automationName: 'A'}), /include a platformName/);
      await assert.rejects(
        matcher.findMatchingDriver({automationName: 'A', platformName: 'Android'}),
        /Supported platformNames are: \["iOS"\]/,
      );
    }
  });

  it('uses the session loader for installed entries in a mixed selection', async function (t) {
    class Initial extends TestDriver {}
    class Reloaded extends TestDriver {}
    const installed = {
      a: {automationName: 'A', mainClass: 'Initial', platformNames: ['iOS'], version: '1.0.0', installPath: '/unused'},
    } as unknown as typeof driverConfig.installedExtensions;
    t.mock.getter(driverConfig, 'installedExtensions', () => installed);
    let current = Initial;
    const loader = t.mock.method(driverConfig, 'requireAsync', async () => current);
    const {matcher} = await loadActiveDrivers(driverConfig, 1, ['a', entry(TestDriver)]);
    const caps = {automationName: 'A', platformName: 'iOS'};
    assert.equal((await matcher.findMatchingDriver(caps)).driver, Initial);
    current = Reloaded;
    assert.equal((await matcher.findMatchingDriver(caps)).driver, Reloaded);
    assert.equal((await matcher.findMatchingDriver({...caps, automationName: 'Example'})).driver, TestDriver);
    assert.equal(loader.mock.callCount(), 3);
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

  it('should reject an embedded name that conflicts with installed metadata', async function (t) {
    const installed = {example: {automationName: 'Other'}} as unknown as typeof driverConfig.installedExtensions;
    t.mock.getter(driverConfig, 'installedExtensions', () => installed);
    await assert.rejects(loadActiveDrivers(driverConfig, 1, [entry(TestDriver)]), {
      name: 'TypeError',
      message: /both use the name 'example' for different automation names/,
    });
    assert.deepEqual(driverConfig.automationNames, {example: 'Other'});
  });

  it('should preserve a manifest name that is also an object property', async function () {
    const {matcher} = await loadActiveDrivers(driverConfig, 1, [entry(TestDriver, {driverName: '__proto__'})]);
    assert.deepEqual(matcher.automationNames, {['__proto__']: 'Example'});
  });

  it('should activate an equivalent repeated entry only once', async function () {
    const first = entry(TestDriver);
    const second = entry({ExampleDriver: TestDriver}, {platformNames: ['TVOS', 'ios', 'iOS', 'watchOS']});
    const {classes: drivers} = await loadActiveDrivers(driverConfig, 1, [first, second]);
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
      a: {automationName: 'A', platformNames: ['iOS'], version: '1.0.0'},
      b: {automationName: 'B', platformNames: ['iOS'], version: '1.0.0'},
    } as unknown as typeof driverConfig.installedExtensions;
    const importedB = entry(BDriver, {driverName: 'b', automationName: 'B', mainClass: 'BDriver'});
    for (const selections of [
      ['a', 'b'],
      ['a', importedB],
      ['b', 'a', importedB, importedB],
    ] as const) {
      const config = DriverConfig.create(
        Manifest.getInstance('order-' + selections.length + '-' + typeof selections[1]),
      );
      t.mock.getter(config, 'installedExtensions', () => installed);
      t.mock.method(config, 'requireAsync', async (name: string) => (name === 'a' ? ADriver : BDriver));
      const {classes: drivers, hookNames} = await loadActiveDrivers(config, 1, selections);
      assert.deepEqual(hookNames, ['a', 'b']);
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
