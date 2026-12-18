import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';

import {fs, tempDir} from '../../../lib/index.js';
import {ZipEntryWriter} from '../../../lib/internal/zip-entry-writer.js';
import {extractZipStream} from '../../../lib/internal/zip-stream-parser.js';
import {isWindows} from '../../../lib/system.js';
import {type BuildEntry, buildZip, chunked} from '../../zip-builder.js';

const log = {warn() {}, debug() {}};

describe('extractZipStream() with pending file writes', function () {
  let root: string;
  // Files are opened late, so the folder checks of the next entries run before the files exist
  let slowFs: typeof fs;

  beforeEach(async function () {
    root = await fs.realpath(await tempDir.openDir());
    slowFs = {
      ...fs,
      openFile: async (...args: Parameters<typeof fs.openFile>) => {
        await sleep(30);
        return await fs.openFile(...args);
      },
    } as typeof fs;
  });

  afterEach(async function () {
    await fs.rimraf(root);
  });

  async function extract(entries: BuildEntry[]) {
    const writer = new ZipEntryWriter({dir: root, fs: slowFs});
    await extractZipStream(chunked(buildZip(entries), [65_536]), writer, {log});
  }

  it('should not turn a file that is being written into a folder', async function () {
    await assert.rejects(
      extract([
        {name: 'd', data: 'x'},
        {name: 'd/f', data: 'y'},
      ]),
      /over existing file/,
    );
  });

  it('should not turn a file that is being written into a folder for a folder entry', async function () {
    await assert.rejects(
      extract([
        {name: 'a/d', data: 'x'},
        {name: 'a/d/', mode: 0o40755},
      ]),
      /over existing file/,
    );
  });

  it('should wait for a file that is being written below a folder link', {skip: isWindows()}, async function () {
    await fs.mkdir(path.join(root, 'real'));
    await fs.symlink('real', path.join(root, 'link'));
    await assert.rejects(
      extract([
        {name: 'link/d', data: 'x'},
        {name: 'link/d/f', data: 'y'},
      ]),
      /over existing file/,
    );
  });

  it('should still write independent entries', async function () {
    await extract([
      {name: 'a/f', data: 'x'},
      {name: 'a/b/g', data: 'y'},
    ]);
    assert.strictEqual(await fs.readFile(path.join(root, 'a', 'b', 'g'), 'utf8'), 'y');
  });
});
