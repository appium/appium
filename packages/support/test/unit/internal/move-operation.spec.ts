import assert from 'node:assert/strict';
import {promises as fsPromises} from 'node:fs';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {createSandbox} from 'sinon';

import {fs, tempDir} from '../../../lib/index.js';
import {MoveOperation} from '../../../lib/internal/move-operation.js';

describe('MoveOperation failure handling', function () {
  const sandbox = createSandbox();
  let root: string;
  let source: string;
  let destination: string;

  beforeEach(async function () {
    root = await tempDir.openDir();
    source = path.join(root, 'source');
    destination = path.join(root, 'destination');
    await fsPromises.writeFile(source, 'payload');
  });

  afterEach(async function () {
    sandbox.restore();
    await fs.rimraf(root);
  });

  it('preserves both files when clobber is disabled', async function () {
    await fsPromises.writeFile(destination, 'original');

    const move = new MoveOperation(source, destination, {clobber: false}, fs);
    await assert.rejects(move.move(), {code: 'EEXIST'});

    assert.equal(await fsPromises.readFile(source, 'utf8'), 'payload');
    assert.equal(await fsPromises.readFile(destination, 'utf8'), 'original');
  });

  it('does not fall back to copying on a permission error', async function () {
    sandbox.stub(fsPromises, 'rename').rejects(Object.assign(new Error('permission denied'), {code: 'EACCES'}));
    const copy = sandbox.spy(fsPromises, 'cp');

    await assert.rejects(new MoveOperation(source, destination, {}, fs).move(), {code: 'EACCES'});

    assert.equal(copy.callCount, 0);
    assert.equal(await fsPromises.readFile(source, 'utf8'), 'payload');
    await assert.rejects(fsPromises.lstat(destination), {code: 'ENOENT'});
  });

  it('leaves the source intact and the partial destination when a cross-device copy fails', async function () {
    sandbox.stub(fsPromises, 'rename').rejects(Object.assign(new Error('cross-device'), {code: 'EXDEV'}));
    sandbox.stub(fsPromises, 'cp').callsFake(async (_src, dest) => {
      await fsPromises.writeFile(dest, 'pay');
      throw Object.assign(new Error('disk full'), {code: 'ENOSPC'});
    });

    await assert.rejects(new MoveOperation(source, destination, {}, fs).move(), {code: 'ENOSPC'});

    assert.equal(await fsPromises.readFile(source, 'utf8'), 'payload');
    assert.equal(await fsPromises.readFile(destination, 'utf8'), 'pay');
  });
});
