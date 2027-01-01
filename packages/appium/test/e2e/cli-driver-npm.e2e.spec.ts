import assert from 'node:assert/strict';
import {unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {after, before, beforeEach, describe, it} from 'node:test';

import {DRIVER_TYPE, KNOWN_DRIVERS} from '../../lib/constants.js';
import {APPIUM_VER} from '../../lib/helpers/build.js';
import {resolveFrom} from '../../lib/utils/index.js';
import {assertDeepInclude, TEST_DRIVER_DIR, useDriverCli} from './cli-driver-helpers.js';
import {runAppiumRaw} from './e2e-helpers.js';
import {DRIVER_DEPENDENCY, type DriverRegistry, startDriverRegistry} from './npm-registry-fixture.js';

const PACKAGE_NAME = '@appium/test-registry-driver';
const DRIVER_NAME = 'test-registry';
const OLDER_VERSION = '1.0.0';
const SAFE_VERSION = '1.1.0';
const LATEST_VERSION = '2.0.0';

describe('Driver CLI with a local npm registry', {timeout: 600000}, function () {
  const env: Record<string, string> = {};
  const cli = useDriverCli(env);
  let registry: DriverRegistry | undefined;

  before(async function () {
    registry = await startDriverRegistry([
      {
        name: PACKAGE_NAME,
        driverName: DRIVER_NAME,
        versions: [OLDER_VERSION, SAFE_VERSION, LATEST_VERSION],
        distTags: {latest: LATEST_VERSION, previous: OLDER_VERSION},
      },
      {
        name: KNOWN_DRIVERS.uiautomator2,
        driverName: 'uiautomator2',
        versions: [OLDER_VERSION],
        distTags: {latest: OLDER_VERSION},
      },
    ]);
    Object.assign(env, registry.env);
  });

  beforeEach(async function () {
    await cli.resetAppiumHome();
    await writeFile(
      path.join(cli.appiumHome, 'package.json'),
      JSON.stringify({name: 'my-project', devDependencies: {appium: APPIUM_VER}}),
    );
  });

  after(async function () {
    await registry?.close();
  });

  it('installs the known driver alias using the registry package name', async function () {
    const ret = await cli.runInstall(['uiautomator2']);
    assertDeepInclude(ret.uiautomator2, {
      pkgName: KNOWN_DRIVERS.uiautomator2,
      installType: 'npm',
      installSpec: 'uiautomator2',
    });
    const list = await cli.runList(['--installed']);
    assertDeepInclude(list.uiautomator2, ret.uiautomator2);
    const driver = await resolveFrom(cli.appiumHome, `${KNOWN_DRIVERS.uiautomator2}/package.json`);
    await resolveFrom(path.dirname(driver), `${DRIVER_DEPENDENCY}/package.json`);
  });

  for (const [suffix, expectedVersion] of [
    ['', LATEST_VERSION],
    [`@${OLDER_VERSION}`, OLDER_VERSION],
    ['@previous', OLDER_VERSION],
  ]) {
    it(`installs the version selected by ${suffix || 'the default tag'}`, async function () {
      const installSpec = PACKAGE_NAME + suffix;
      const result = await cli.runInstall([installSpec, '--source', 'npm']);
      assertDeepInclude(result[DRIVER_NAME], {
        pkgName: PACKAGE_NAME,
        installSpec,
        installType: 'npm',
        version: expectedVersion,
      });
      const list = await cli.runList(['--installed']);
      assertDeepInclude(list[DRIVER_NAME], result[DRIVER_NAME]);
      await resolveFrom(cli.appiumHome, `${PACKAGE_NAME}/package.json`);
    });
  }

  it('keeps npm and local drivers installed side by side', async function () {
    await cli.runInstall([PACKAGE_NAME, '--source', 'npm']);
    await cli.runInstall(['--source', 'local', TEST_DRIVER_DIR]);
    const list = await cli.runList(['--installed']);
    assert.ok(list[DRIVER_NAME]);
    assert.ok(list.test);
    await resolveFrom(cli.appiumHome, `${PACKAGE_NAME}/package.json`);
    await resolveFrom(cli.appiumHome, '@appium/test-driver/package.json');
  });

  it('keeps both registry drivers when starting with an empty APPIUM_HOME', async function () {
    await unlink(path.join(cli.appiumHome, 'package.json'));
    await cli.runInstall([PACKAGE_NAME, '--source', 'npm']);
    await cli.runInstall(['uiautomator2']);
    const list = await cli.runList(['--installed']);
    assert.ok(list[DRIVER_NAME]);
    assert.ok(list.uiautomator2);
    await resolveFrom(cli.appiumHome, `${PACKAGE_NAME}/package.json`);
    await resolveFrom(cli.appiumHome, `${KNOWN_DRIVERS.uiautomator2}/package.json`);
  });

  it('reports safe and major updates with --updates', async function () {
    await cli.runInstall([`${PACKAGE_NAME}@${OLDER_VERSION}`, '--source', 'npm']);
    const list = await cli.runList(['--updates']);
    assert.strictEqual(list[DRIVER_NAME].updateVersion, SAFE_VERSION);
    assert.strictEqual(list[DRIVER_NAME].unsafeUpdateVersion, LATEST_VERSION);
    const result = await runAppiumRaw(cli.appiumHome, [DRIVER_TYPE, 'list', '--updates'], {env});
    if ('command' in result) {
      throw result;
    }
    assert.ok(result.stdout.includes(`${LATEST_VERSION} available`));
  });

  it('can list updates for a local driver absent from the registry', async function () {
    await cli.runInstall(['--source', 'local', TEST_DRIVER_DIR]);
    const list = await cli.runList(['--updates']);
    assert.strictEqual(list.test.installed, true);
    assert.strictEqual(list.test.updateVersion, undefined);
    assert.strictEqual(list.test.updateError, undefined);
  });
});
