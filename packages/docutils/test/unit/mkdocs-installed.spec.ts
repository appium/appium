import assert from 'node:assert/strict';
import {after, before, beforeEach, describe, it, mock} from 'node:test';

import {fs} from '@appium/support';
import * as teenProcess from 'teen_process';

import type * as FsModule from '../../lib/fs.js';

const PYTHON_PATH = '/usr/bin/python3';

describe('isMkDocsInstalled()', function () {
  const exec = mock.fn<(cmd: string, args: string[]) => Promise<{stdout: string; stderr: string; code: number}>>();
  let isMkDocsInstalled: typeof FsModule.isMkDocsInstalled;

  before(async function () {
    // `lib/fs.ts` picks up both of these when it is loaded
    mock.module('teen_process', {namedExports: {...teenProcess, exec}});
    mock.method(fs, 'which', async (name: string) => (name === 'mkdocs' ? null : PYTHON_PATH));
    ({isMkDocsInstalled} = await import('../../lib/fs.js'));
  });

  beforeEach(function () {
    isMkDocsInstalled.cache.clear();
  });

  after(function () {
    mock.restoreAll();
  });

  it('should find MkDocs that is not in PATH but can be run by Python', async function () {
    exec.mock.mockImplementation(async (cmd, args) => {
      // MkDocs exits with code 2 for unknown options, and without a command (since click 8.2.0)
      if (args.join(' ') !== '-m mkdocs --version') {
        throw Object.assign(new Error(`Command '${cmd} ${args.join(' ')}' exited with code 2`), {code: 2});
      }
      return {stdout: 'python -m mkdocs, version 1.6.1', stderr: '', code: 0};
    });

    assert.equal(await isMkDocsInstalled(), true);
  });

  it('should not find MkDocs when Python cannot run it', async function () {
    exec.mock.mockImplementation(async () => {
      throw Object.assign(new Error('No module named mkdocs'), {code: 1});
    });

    assert.equal(await isMkDocsInstalled(), false);
  });
});
