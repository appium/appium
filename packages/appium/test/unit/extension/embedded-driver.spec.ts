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

describe('embedded driver selection', function () {
  const shared = DriverConfig.create(Manifest.getInstance('embedded-driver-spec'));
  let driverConfig: DriverConfig;

  beforeEach(function () {
    driverConfig = shared.createServerConfig();
  });

  it('should reject different embedded classes with the same automation name', async function () {
    class FirstDriver extends TestDriver {
      static automationName = 'Shared';
    }
    class SecondDriver extends TestDriver {
      static automationName = 'shared';
    }
    await assert.rejects(loadActiveDrivers(driverConfig, 1, [FirstDriver, SecondDriver]), /Multiple embedded drivers/);
  });

  it('should reject embedded automation names that derive the same driver name', async function () {
    class FirstDriver extends TestDriver {
      static automationName = 'My-Driver';
    }
    class SecondDriver extends TestDriver {
      static automationName = 'MyDriver';
    }
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [FirstDriver, SecondDriver]),
      /derive the driver name 'mydriver'/,
    );
  });

  it('should reject an embedded automation name without a usable driver name', async function () {
    class InvalidDriver extends TestDriver {
      static automationName = '!';
    }
    await assert.rejects(loadActiveDrivers(driverConfig, 1, [InvalidDriver]), /Could not derive a driver name/);
  });

  it('should activate a repeated embedded constructor only once', async function () {
    class EmbeddedDriver extends TestDriver {}
    const drivers = await loadActiveDrivers(driverConfig, 1, [EmbeddedDriver, {default: EmbeddedDriver}]);
    assert.deepEqual([...drivers], [[EmbeddedDriver, 'embedded']]);
  });

  it('should reject conflicting platforms for the same embedded class and automation name', async function () {
    class SharedDriver extends TestDriver {}
    const ios = {driver: SharedDriver, automationName: 'Shared', platformNames: ['iOS']};
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [ios, {...ios, platformNames: ['Android']}]),
      /Conflicting platformNames/,
    );
    await assert.rejects(loadActiveDrivers(driverConfig, 1, [ios, SharedDriver]), /Conflicting platformNames/);
    assert.equal(
      (await driverConfig.findMatchingDriver({automationName: 'Shared', platformName: 'iOS'})).driver,
      SharedDriver,
    );
  });

  it('should ignore case, order and duplicates when comparing equivalent embedded platforms', async function () {
    class SharedDriver extends TestDriver {}
    const first = {driver: SharedDriver, platformNames: ['iOS', 'tvOS']};
    const second = {driver: SharedDriver, platformNames: ['TVOS', 'ios', 'iOS']};
    const drivers = await loadActiveDrivers(driverConfig, 1, [first, second]);
    assert.deepEqual([...drivers], [[SharedDriver, 'shared']]);
    await assert.rejects(
      driverConfig.findMatchingDriver({automationName: 'Shared', platformName: 'Android'}),
      /platformName 'Android'/,
    );
  });

  it('should reject an ambiguous module namespace', async function () {
    class FirstDriver extends TestDriver {}
    class SecondDriver extends TestDriver {}
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [{FirstDriver, SecondDriver}]),
      /exactly one Appium driver class/,
    );
  });

  it('should load the literal imported driver module without Appium discovery', async function () {
    class LiteralDriver {
      async createSession(): Promise<void> {}
    }
    const driver = LiteralDriver as unknown as DriverClass;
    const moduleNamespace = {default: driver, LiteralDriver: driver};

    const drivers = await loadActiveDrivers(driverConfig, 1, [moduleNamespace]);
    assert.equal([...drivers.keys()][0], driver);
    assert.deepEqual([...drivers.values()], ['literal']);
    assert.deepEqual(
      await driverConfig.findMatchingDriver({
        automationName: 'Literal',
        platformName: 'Fake',
      }),
      {driver, version: '', driverName: 'literal'},
    );
    assert.deepEqual(driverConfig.manifest.getExtensionData('driver'), {});
  });

  it('should reject a session for a platform excluded by the embedded driver', async function () {
    class IOSDriver extends TestDriver {
      static platformNames = ['iOS'];
    }
    driverConfig.addEmbeddedDriver(IOSDriver);
    await assert.rejects(
      driverConfig.findMatchingDriver({automationName: 'IOS', platformName: 'Android'}),
      /platformName 'Android'/,
    );
    assert.equal(
      (await driverConfig.findMatchingDriver({automationName: 'ios', platformName: 'IOS'})).driver,
      IOSDriver,
    );
  });

  it('should reject invalid embedded platform metadata', function () {
    class InvalidDriver extends TestDriver {
      static platformNames = ['iOS', 42];
    }
    assert.throws(() => driverConfig.addEmbeddedDriver(InvalidDriver), /platformNames/);
  });

  it('should use explicit metadata when the class name differs from the published automation name', async function () {
    class AndroidUiautomator2Driver extends TestDriver {}
    const entry = {driver: AndroidUiautomator2Driver, automationName: 'UiAutomator2', platformNames: ['Android']};
    const drivers = await loadActiveDrivers(driverConfig, 1, [entry]);
    assert.deepEqual([...drivers], [[AndroidUiautomator2Driver, 'uiautomator2']]);
    assert.deepEqual(driverConfig.getAutomationNames(), {uiautomator2: 'UiAutomator2'});
    assert.equal(
      (await driverConfig.findMatchingDriver({automationName: 'uiautomator2', platformName: 'ANDROID'})).driver,
      AndroidUiautomator2Driver,
    );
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

  it('should reject invalid explicit driver metadata', async function () {
    class ImportedDriver extends TestDriver {}
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [{driver: ImportedDriver, automationName: 42}]),
      /automationName/,
    );
    await assert.rejects(
      loadActiveDrivers(driverConfig, 1, [{driver: ImportedDriver, platformNames: []}]),
      /platformNames/,
    );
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
    for (const selections of [
      ['a', 'b'],
      ['a', BDriver],
      ['b', 'a', BDriver, BDriver],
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
