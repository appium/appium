import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {DRIVER_TYPE, EXT_SUBCOMMAND_LIST as LIST, KNOWN_DRIVERS} from '../../lib/constants.js';
import {useDriverCli} from './cli-driver-helpers.js';
import {runAppiumRaw} from './e2e-helpers.js';

describe('Driver CLI', {timeout: 150000}, function () {
  const cli = useDriverCli();

  describe(LIST, function () {
    it('should list available drivers', async function () {
      const {stdout} = await runAppiumRaw(cli.appiumHome, [DRIVER_TYPE, LIST], {});
      for (const d of Object.keys(KNOWN_DRIVERS)) {
        assert.match(stdout, new RegExp(`${d}.+[not installed]`));
      }
    });

    it('should list available drivers in json format', async function () {
      const driverData = await cli.runList();
      for (const d of Object.keys(KNOWN_DRIVERS) as (keyof typeof KNOWN_DRIVERS)[]) {
        assert.strictEqual(driverData[d].installed, false);
        assert.strictEqual(driverData[d].pkgName, KNOWN_DRIVERS[d]);
        if (driverData[d].repositoryUrl) {
          assert.strictEqual(typeof driverData[d].repositoryUrl, 'string');
        }
      }
    });

    it('should allow filtering by installed drivers', async function () {
      const out = await cli.runList(['--installed']);
      assert.deepStrictEqual(out, {});
    });
  });
});
