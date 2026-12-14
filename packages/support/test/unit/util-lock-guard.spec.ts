import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {sleep} from 'asyncbox';

import {fs, tempDir} from '../../lib/index.js';
import * as util from '../../lib/util.js';

describe('util lock file guard and base64', function () {
  let tmpRoot: string | null = null;
  let tmpFile: string;
  const content = 'YOLO';

  beforeEach(async function () {
    tmpRoot = await tempDir.openDir();
    tmpFile = path.resolve(tmpRoot, 'example.txt');
    await fs.writeFile(tmpFile, content, 'utf8');
  });

  afterEach(async function () {
    if (tmpRoot) {
      await fs.rimraf(tmpRoot);
    }
    tmpRoot = null;
  });

  describe('toInMemoryBase64()', function () {
    it('should convert a file to base64 encoding', async function () {
      const data = await util.toInMemoryBase64(tmpFile);
      const fileContent = await fs.readFile(tmpFile);
      assert.strictEqual(data.toString(), fileContent.toString('base64'));
    });
  });

  describe('getLockFileGuard()', function () {
    let lockFile: string;
    let testFile: string;
    let guardTmpRoot: string;

    async function guardedBehavior(text: string, msBeforeActing: number) {
      await sleep(msBeforeActing);
      await fs.appendFile(testFile, text, 'utf8');
      return text;
    }

    async function testFileContents(): Promise<string> {
      return (await fs.readFile(testFile)).toString('utf8');
    }

    beforeEach(async function () {
      guardTmpRoot = await tempDir.openDir();
      lockFile = path.resolve(guardTmpRoot, 'test.lock');
      testFile = path.resolve(guardTmpRoot, 'test');
      await fs.writeFile(testFile, 'a', 'utf8');
    });

    afterEach(async function () {
      try {
        await Promise.all([lockFile, testFile].map((p) => fs.unlink(p)));
      } catch {
        // ignore
      }
    });

    it('should lock a file during the given behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      assert.strictEqual(await guard.check(), false);
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const guardPromise = guard(async () => {
        await released;
        return await guardedBehavior('b', 0);
      });
      try {
        assert.strictEqual(await guard.check(), true);
      } finally {
        release();
      }
      await guardPromise;
      assert.strictEqual(await guard.check(), false);
      assert.strictEqual(await testFileContents(), 'ab');
    });

    it('should recover a broken lock file', async function () {
      await fs.writeFile(lockFile, 'dummy', 'utf8');
      const guard = util.getLockFileGuard(lockFile, {
        timeout: 0.3,
        tryRecovery: true,
      });
      await guard(async () => await guardedBehavior('b', 150));
      assert.strictEqual(await guard.check(), false);
      assert.strictEqual(await testFileContents(), 'ab');
    });

    it('should block other behavior until the lock is released', async function () {
      // First prove that without a lock, we get races.
      assert.strictEqual(await testFileContents(), 'a');
      const unguardedPromise1 = guardedBehavior('b', 150);
      const unguardedPromise2 = guardedBehavior('c', 30);
      await unguardedPromise1;
      await unguardedPromise2;
      assert.strictEqual(await testFileContents(), 'acb');

      // Now prove that with a lock, we don't get any interlopers.
      const guard = util.getLockFileGuard(lockFile);
      const guardPromise1 = guard(async () => await guardedBehavior('b', 150));
      const guardPromise2 = guard(async () => await guardedBehavior('c', 30));
      await guardPromise1;
      await guardPromise2;
      assert.strictEqual(await testFileContents(), 'acbbc');
    });

    it('should return the result of the guarded behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      const guardPromise1 = guard(async () => await guardedBehavior('hello', 150));
      const guardPromise2 = guard(async () => await guardedBehavior('world', 30));
      const ret1 = await guardPromise1;
      const ret2 = await guardPromise2;
      assert.strictEqual(ret1, 'hello');
      assert.strictEqual(ret2, 'world');
    });

    it('should time out if the lock is not released', {timeout: 5000}, async function () {
      const guard = util.getLockFileGuard(lockFile, {timeout: 0.3});
      const p1 = guard(async () => await guardedBehavior('hello', 900));
      const p2 = guard(async () => await guardedBehavior('world', 10));
      await assert.rejects(p2, /not acquire lock/);
      assert.strictEqual(await p1, 'hello');
    });

    it('should still release lock if guarded behavior fails', {timeout: 5000}, async function () {
      const guard = util.getLockFileGuard(lockFile);
      const p1 = guard(async () => {
        await sleep(150);
        throw new Error('bad');
      });
      const p2 = guard(async () => await guardedBehavior('world', 30));
      await assert.rejects(p1, /bad/);
      assert.strictEqual(await p2, 'world');
    });
  });
});
