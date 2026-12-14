import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {createSandbox} from 'sinon';
import type {SinonFakeTimers} from 'sinon';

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
    let clock: SinonFakeTimers;
    const sandbox = createSandbox();

    /** A promise that is settled from the outside, so tests do not depend on elapsed time. */
    function gate() {
      let open!: () => void;
      let fail!: (err: Error) => void;
      const promise = new Promise<void>((resolve, reject) => {
        open = resolve;
        fail = reject;
      });
      return {promise, open, fail};
    }

    async function append(text: string) {
      await fs.appendFile(testFile, text, 'utf8');
      return text;
    }

    async function testFileContents(): Promise<string> {
      return (await fs.readFile(testFile)).toString('utf8');
    }

    /** Lets the fake lock polling run (real file system calls need real turns) for `ms` ms. */
    async function advance(ms: number) {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        await clock.tickAsync(100);
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    /** Advances the fake time until the promise settles. */
    async function settle<T>(promise: Promise<T>): Promise<T> {
      let settled = false;
      promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      for (let i = 0; i < 1000 && !settled; i++) {
        await advance(100);
      }
      assert.ok(settled, 'the promise did not settle');
      return await promise;
    }

    beforeEach(async function () {
      guardTmpRoot = await tempDir.openDir();
      lockFile = path.resolve(guardTmpRoot, 'test.lock');
      testFile = path.resolve(guardTmpRoot, 'test');
      await fs.writeFile(testFile, 'a', 'utf8');
      clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    });

    afterEach(async function () {
      sandbox.restore();
      await fs.rimraf(guardTmpRoot);
    });

    it('should lock a file during the given behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      assert.strictEqual(await guard.check(), false);
      const hold = gate();
      const guardPromise = guard(async () => {
        await hold.promise;
        return await append('b');
      });
      try {
        assert.strictEqual(await guard.check(), true);
      } finally {
        hold.open();
      }
      await guardPromise;
      assert.strictEqual(await guard.check(), false);
      assert.strictEqual(await testFileContents(), 'ab');
    });

    it('should recover a broken lock file', async function () {
      await fs.writeFile(lockFile, 'dummy', 'utf8');
      const guard = util.getLockFileGuard(lockFile, {timeout: 3, tryRecovery: true});
      await settle(guard(async () => await append('b')));
      assert.strictEqual(await guard.check(), false);
      assert.strictEqual(await testFileContents(), 'ab');
    });

    it('should block other behavior until the lock is released', async function () {
      // First prove that without a lock, we get races.
      assert.strictEqual(await testFileContents(), 'a');
      const unguardedHold = gate();
      const unguardedPromise1 = unguardedHold.promise.then(() => append('b'));
      await append('c');
      unguardedHold.open();
      await unguardedPromise1;
      assert.strictEqual(await testFileContents(), 'acb');

      // Now prove that with a lock, we don't get any interlopers.
      const guard = util.getLockFileGuard(lockFile);
      const hold = gate();
      const guardPromise1 = guard(async () => {
        await hold.promise;
        return await append('b');
      });
      const guardPromise2 = guard(async () => await append('c'));
      await advance(500);
      assert.strictEqual(await testFileContents(), 'acb');
      hold.open();
      await settle(Promise.all([guardPromise1, guardPromise2]));
      assert.strictEqual(await testFileContents(), 'acbbc');
    });

    it('should return the result of the guarded behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      const hold = gate();
      const guardPromise1 = guard(async () => {
        await hold.promise;
        return await append('hello');
      });
      const guardPromise2 = guard(async () => await append('world'));
      await advance(200);
      hold.open();
      const [ret1, ret2] = await settle(Promise.all([guardPromise1, guardPromise2]));
      assert.strictEqual(ret1, 'hello');
      assert.strictEqual(ret2, 'world');
    });

    it('should time out if the lock is not released', async function () {
      const guard = util.getLockFileGuard(lockFile, {timeout: 0.5});
      const hold = gate();
      const p1 = guard(async () => {
        await hold.promise;
        return await append('hello');
      });
      const p2 = guard(async () => await append('world'));
      await assert.rejects(settle(p2), /not acquire lock/);
      hold.open();
      assert.strictEqual(await p1, 'hello');
    });

    it('should still release lock if guarded behavior fails', async function () {
      const guard = util.getLockFileGuard(lockFile);
      const hold = gate();
      const p1 = guard(async () => {
        await hold.promise;
        throw new Error('bad');
      });
      const p2 = guard(async () => await append('world'));
      await advance(200);
      hold.open();
      await assert.rejects(settle(p1), /bad/);
      assert.strictEqual(await settle(p2), 'world');
    });
  });
});
