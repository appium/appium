import assert from 'node:assert/strict';
import {it} from 'node:test';

import {tempDir, fs} from '@appium/support';

import {main} from '../../lib/main.js';

it('should reject an imported driver without its package metadata', async function (t) {
  const appiumHome = await tempDir.openDir();
  t.after(() => fs.rimraf(appiumHome));
  await assert.rejects(
    main({
      appiumHome,
      loglevel: 'error',
      throwInsteadOfExit: true,
      // @ts-expect-error An imported driver must include its package.json.
      useDrivers: [{driver: class TestDriver {}}],
    }),
    {name: 'TypeError', message: /packageJson/},
  );
});
