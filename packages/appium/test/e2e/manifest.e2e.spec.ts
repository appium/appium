import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it} from 'node:test';

import {fs, tempDir} from '@appium/support';
import * as YAML from 'yaml';

import {CURRENT_SCHEMA_REV, DRIVER_TYPE, EXT_SUBCOMMAND_LIST as LIST} from '../../lib/constants.js';
import {MANIFEST_RELATIVE_PATH} from '../../lib/utils/index.js';
import {FAKE_DRIVER_DIR, FAKE_PLUGIN_DIR} from '../helpers.js';
import {linkExtensions, runAppiumJson} from './e2e-helpers.js';

interface FixtureManifest {
  schemaRev: number;
  drivers: {fake: {installPath?: string}};
  plugins: {fake: {installPath?: string}};
}

describe('manifest handling', function () {
  it('restores both driver and plugin paths when upgrading a revision 2 manifest', async function (t) {
    const home = await tempDir.openDir();
    t.after(() => fs.rimraf(home));
    await linkExtensions(home, [FAKE_DRIVER_DIR, FAKE_PLUGIN_DIR]);
    const manifestPath = path.join(home, MANIFEST_RELATIVE_PATH);
    const readManifest = async (): Promise<FixtureManifest> => YAML.parse(await fs.readFile(manifestPath, 'utf8'));
    const list = () => runAppiumJson(home, [DRIVER_TYPE, LIST, '--installed']);

    await list();
    const original = await readManifest();
    const driverPath = original.drivers.fake.installPath;
    const pluginPath = original.plugins.fake.installPath;
    assert.ok(driverPath);
    assert.ok(pluginPath);

    // Keep the installed packages intact and downgrade only the cached manifest.
    original.schemaRev = 2;
    delete original.drivers.fake.installPath;
    delete original.plugins.fake.installPath;
    await fs.writeFile(manifestPath, YAML.stringify(original));

    const installed = await list();
    assert.ok(installed && typeof installed === 'object' && 'fake' in installed);
    const upgraded = await readManifest();
    assert.strictEqual(upgraded.schemaRev, CURRENT_SCHEMA_REV);
    assert.strictEqual(upgraded.drivers.fake.installPath, driverPath);
    assert.strictEqual(upgraded.plugins.fake.installPath, pluginPath);
  });
});
