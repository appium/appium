import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import {BaseDriver} from '@appium/base-driver';
import type {DriverClass} from '@appium/types';

import {DriverConfig} from '../../../lib/extension/driver-config.js';
import {loadActiveDrivers} from '../../../lib/extension/index.js';
import {Manifest} from '../../../lib/extension/manifest/index.js';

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
});
