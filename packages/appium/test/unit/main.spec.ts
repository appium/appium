import assert from 'node:assert/strict';
import {it} from 'node:test';

import {tempDir, fs} from '@appium/support';

import {main} from '../../lib/main.js';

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
