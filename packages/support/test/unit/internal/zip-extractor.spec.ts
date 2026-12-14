import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs, tempDir} from '../../../lib/index.js';
import type {ExtractFs} from '../../../lib/internal/fs-like.js';
import {LOCAL_HEADER_SIZE} from '../../../lib/internal/zip-entry-sink.js';
import {ZipExtractor} from '../../../lib/internal/zip-extractor.js';
import {buildZip} from '../../zip-builder.js';

// Same limit as in zip-extractor.ts
const MAX_SYMLINK_TARGET_SIZE = 64 * 1024;
const SYMLINK_MODE = 0o120777;

/** Bytes that deflate cannot shrink, the same on every run */
function incompressibleBytes(size: number): Buffer {
  const blocks: Buffer[] = [];
  for (let i = 0; blocks.length * 32 < size; i++) {
    blocks.push(crypto.createHash('sha256').update(String(i)).digest());
  }
  return Buffer.concat(blocks).subarray(0, size);
}

describe('internal/zip-extractor', function () {
  let tmpRoot: string;
  let archive: string;
  let dir: string;

  beforeEach(async function () {
    tmpRoot = await fs.realpath(await tempDir.openDir());
    archive = path.join(tmpRoot, 'test.zip');
    dir = path.join(tmpRoot, 'out');
    await fs.mkdir(dir);
  });

  afterEach(async function () {
    await fs.rimraf(tmpRoot);
  });

  async function extract(bytes: Buffer, extractFs: ExtractFs = fs): Promise<void> {
    await fs.writeFile(archive, bytes);
    await new ZipExtractor(archive, {dir}, extractFs).extract();
  }

  it('should read the entry data in several calls when a read returns fewer bytes', async function () {
    const data = Buffer.from('0123456789'.repeat(50));
    const shortReadFs: ExtractFs = {
      ...fs,
      read: (fd, buffer, offset, length, position) => fs.read(fd, buffer, offset, Math.min(length, 7), position),
    };
    await extract(buildZip([{name: 'f.txt', data, method: 0}]), shortReadFs);
    assert.ok(data.equals(await fs.readFile(path.join(dir, 'f.txt'))));
  });

  it('should reject a symlink entry whose target is too large once inflated', async function () {
    const data = Buffer.alloc(MAX_SYMLINK_TARGET_SIZE + 1, 'a');
    await assert.rejects(
      extract(buildZip([{name: 'link', data, mode: SYMLINK_MODE, method: 8}])),
      /The symlink target of the ZIP entry 'link' is too large/,
    );
    await assert.rejects(fs.lstat(path.join(dir, 'link')), {code: 'ENOENT'});
  });

  it('should reject a symlink entry with too much compressed data', async function () {
    // The central directory claims a tiny target
    const data = incompressibleBytes(MAX_SYMLINK_TARGET_SIZE + 1024);
    await assert.rejects(
      extract(buildZip([{name: 'link', data, size: 1, mode: SYMLINK_MODE, method: 8}])),
      /The symlink target of the ZIP entry 'link' is too large/,
    );
    await assert.rejects(fs.lstat(path.join(dir, 'link')), {code: 'ENOENT'});
  });

  it('should reject an entry whose local header has a wrong signature', async function () {
    const bytes = buildZip([
      {name: 'a.txt', data: 'aa', method: 0},
      {name: 'b.txt', data: 'bbb', method: 0},
    ]);
    const offset = LOCAL_HEADER_SIZE + 'a.txt'.length + 'aa'.length;
    bytes.writeUInt32LE(0, offset);
    await assert.rejects(extract(bytes), {
      message: `Invalid local file header of the ZIP entry at offset ${offset}`,
    });
  });

  it('should reject an entry whose data would end after the end of the archive', async function () {
    const bytes = buildZip([{name: 'f.txt', data: 'abc', method: 0}]);
    // The extra field length of the local header (offset 28) points past the end of the file
    bytes.writeUInt16LE(0xffff, 28);
    await assert.rejects(extract(bytes), {
      message: 'Truncated ZIP archive: the data of the entry at offset 0 is incomplete',
    });
  });
});
