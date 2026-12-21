import assert from 'node:assert/strict';
import path from 'node:path';
import {after, afterEach, before, describe, it, mock} from 'node:test';

import {fs} from '@appium/support';

import type * as FsModule from '../../lib/fs.js';

describe('findPython', function () {
  const originalEnv = process.env.VIRTUAL_ENV;
  const venv = path.resolve('docs-env');
  const python = path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const python3 = path.resolve('system', 'python3');
  let findPython: typeof FsModule.findPython;

  before(async function () {
    // fs.ts memoizes the PATH lookup when the module is loaded.
    mock.method(fs, 'which', async (name: string) => (name === 'python' ? python : python3));
    ({findPython} = await import('../../lib/fs.js'));
  });

  after(function () {
    mock.restoreAll();
  });

  afterEach(function () {
    findPython.cache.clear();
    if (originalEnv === undefined) {
      delete process.env.VIRTUAL_ENV;
    } else {
      process.env.VIRTUAL_ENV = originalEnv;
    }
  });

  it('uses python from the active environment when python3 is outside it', async function () {
    process.env.VIRTUAL_ENV = venv;
    assert.equal(await findPython(), python);
  });

  it('prefers python3 when no environment is active', async function () {
    delete process.env.VIRTUAL_ENV;
    assert.equal(await findPython(), python3);
  });

  it('ignores a stale VIRTUAL_ENV when python comes from elsewhere', async function () {
    process.env.VIRTUAL_ENV = path.resolve('other-env');
    assert.equal(await findPython(), python3);
  });
});
