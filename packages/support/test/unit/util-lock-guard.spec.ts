import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {createSandbox} from 'sinon';
import type {SinonFakeTimers} from 'sinon';

import {fs, tempDir} from '../../lib/index.js';
import {LOCK_EPERM_RETRIES, LOCK_EPERM_RETRY_DELAY_MS} from '../../lib/internal/index.js';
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
    const realSetTimeout = setTimeout;
    const releaseGates: (() => void)[] = [];
    const pending: Promise<unknown>[] = [];

    /** A promise that is settled from the outside, so tests do not depend on elapsed time. */
    function gate() {
      let open!: () => void;
      const promise = new Promise<void>((resolve) => {
        open = resolve;
      });
      releaseGates.push(open);
      return {promise, open};
    }

    async function append(text: string) {
      await fs.appendFile(testFile, text, 'utf8');
      return text;
    }

    async function testFileContents(): Promise<string> {
      return (await fs.readFile(testFile)).toString('utf8');
    }

    /** Observe rejections immediately and keep all guard calls available for cleanup. */
    function track<T>(promise: Promise<T>): Promise<T> {
      pending.push(promise);
      void promise.catch(() => {});
      return promise;
    }

    /** Wait for actual filesystem callbacks before moving the fake clock. */
    async function until(condition: () => boolean, advanceClock = false, guard?: Promise<unknown>) {
      let finished: PromiseSettledResult<unknown> | undefined;
      void guard?.then(
        (value) => (finished = {status: 'fulfilled', value}),
        (reason) => (finished = {status: 'rejected', reason}),
      );
      const deadline = performance.now() + 15_000;
      while (!condition()) {
        if (finished?.status === 'rejected') {
          throw finished.reason;
        }
        assert.ok(!finished, 'the guard settled before the condition became true');
        assert.ok(performance.now() < deadline, 'the condition did not become true');
        if (advanceClock && clock.countTimers()) {
          await clock.nextAsync();
        } else {
          await new Promise((resolve) => realSetTimeout(resolve, 1));
        }
      }
    }

    /** Advance only scheduled timers; a pending filesystem call needs real time. */
    async function settle<T>(promise: Promise<T>): Promise<T> {
      let settled = false;
      void promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      await until(() => settled, true);
      return await promise;
    }

    /** Start a holder and wait until its behavior has actually acquired the lock. */
    async function startHeld<T>(guard: (behavior: () => Promise<T>) => Promise<T>, behavior: () => Promise<T>) {
      const hold = gate();
      let entered = false;
      const promise = track(
        guard(async () => {
          entered = true;
          await hold.promise;
          return await behavior();
        }),
      );
      await until(() => entered, false, promise);
      return {release: hold.open, promise};
    }

    /** Prove the contender reached the polling/retry path before releasing the holder. */
    async function waitForRetry(guard: Promise<unknown>) {
      await until(() => clock.countTimers() > 0, false, guard);
    }

    /**
     * Makes the first `times` attempts to create the lock file fail with EPERM, as Windows does
     * while another process is deleting it. With `asyncOnly`, only the polling attempts of
     * `lockfile.lock()` fail, so the first synchronous attempt still sees the lock held (EEXIST).
     * Returns a function that counts the attempts that can fail.
     */
    function failLockCreationWithEperm(times: number, {asyncOnly = false} = {}): () => number {
      let attempts = 0;
      const shouldFail = (filePath: nodeFs.PathLike, flags: unknown, sync: boolean) =>
        filePath === lockFile && flags === 'wx' && !(sync && asyncOnly) && ++attempts <= times;
      const eperm = () =>
        Object.assign(new Error(`EPERM: operation not permitted, open '${lockFile}'`), {
          code: 'EPERM',
          syscall: 'open',
          path: lockFile,
        });
      const {open, openSync} = nodeFs;
      sandbox.stub(nodeFs, 'openSync').callsFake(((filePath, flags, ...rest) => {
        if (shouldFail(filePath, flags, true)) {
          throw eperm();
        }
        return openSync(filePath, flags, ...rest);
      }) as typeof openSync);
      sandbox.stub(nodeFs, 'open').callsFake(((filePath, flags, ...rest) => {
        if (shouldFail(filePath, flags, false)) {
          const callback = rest.pop() as (err: Error) => void;
          process.nextTick(callback, eperm());
          return;
        }
        return (open as (...args: unknown[]) => void)(filePath, flags, ...rest);
      }) as typeof open);
      return () => attempts;
    }

    beforeEach(async function () {
      guardTmpRoot = await tempDir.openDir();
      lockFile = path.resolve(guardTmpRoot, 'test.lock');
      testFile = path.resolve(guardTmpRoot, 'test');
      await fs.writeFile(testFile, 'a', 'utf8');
      clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    });

    afterEach(async function () {
      try {
        for (const release of releaseGates.splice(0)) {
          release();
        }
        await settle(Promise.allSettled(pending.splice(0)));
      } finally {
        sandbox.restore();
        await fs.rimraf(guardTmpRoot);
      }
    });

    it('should lock a file during the given behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      assert.strictEqual(await guard.check(), false);
      const {release, promise: guardPromise} = await startHeld(guard, async () => append('b'));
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
      const guard = util.getLockFileGuard(lockFile, {timeout: 3, tryRecovery: true});
      await settle(track(guard(async () => await append('b'))));
      assert.strictEqual(await guard.check(), false);
      assert.strictEqual(await testFileContents(), 'ab');
    });

    it('should block other behavior until the lock is released', async function () {
      // First prove that without a lock, we get races.
      assert.strictEqual(await testFileContents(), 'a');
      const unguardedHold = gate();
      const unguardedPromise1 = track(unguardedHold.promise.then(() => append('b')));
      await append('c');
      unguardedHold.open();
      await unguardedPromise1;
      assert.strictEqual(await testFileContents(), 'acb');

      // Now prove that with a lock, we don't get any interlopers.
      const guard = util.getLockFileGuard(lockFile);
      const {release, promise: guardPromise1} = await startHeld(guard, async () => append('b'));
      const guardPromise2 = track(guard(async () => await append('c')));
      await waitForRetry(guardPromise2);
      await clock.nextAsync();
      await waitForRetry(guardPromise2);
      assert.strictEqual(await testFileContents(), 'acb');
      release();
      await guardPromise1;
      await settle(guardPromise2);
      assert.strictEqual(await testFileContents(), 'acbbc');
    });

    it('should return the result of the guarded behavior', async function () {
      const guard = util.getLockFileGuard(lockFile);
      const {release, promise: guardPromise1} = await startHeld(guard, async () => append('hello'));
      const guardPromise2 = track(guard(async () => await append('world')));
      await waitForRetry(guardPromise2);
      release();
      const ret1 = await guardPromise1;
      const ret2 = await settle(guardPromise2);
      assert.strictEqual(ret1, 'hello');
      assert.strictEqual(ret2, 'world');
    });

    it('should time out if the lock is not released', async function () {
      const guard = util.getLockFileGuard(lockFile, {timeout: 0.5});
      const {release, promise: p1} = await startHeld(guard, async () => append('hello'));
      const p2 = track(guard(async () => await append('world')));
      await assert.rejects(settle(p2), /not acquire lock/);
      release();
      assert.strictEqual(await p1, 'hello');
      assert.strictEqual(await testFileContents(), 'ahello');
      assert.strictEqual(await guard.check(), false);
    });

    it('should retry EPERM on Windows while the lock file is being released', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      const guard = util.getLockFileGuard(lockFile);
      const {release, promise: p1} = await startHeld(guard, async () => append('b'));
      const attempts = failLockCreationWithEperm(2);
      const p2 = track(guard(async () => await append('c')));
      // Get past both synchronous EPERMs and enter the held-lock polling path.
      await until(() => attempts() > 2, true, p2);
      await waitForRetry(p2);
      assert.strictEqual(await testFileContents(), 'a');
      release();
      assert.strictEqual(await p1, 'b');
      assert.strictEqual(await settle(p2), 'c');
      assert.strictEqual(await testFileContents(), 'abc');
      assert.ok(attempts() > 3);
      assert.strictEqual(await guard.check(), false);
    });

    it('should give up on a persistent EPERM on Windows', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      const attempts = failLockCreationWithEperm(Infinity);
      const guard = util.getLockFileGuard(lockFile);
      await assert.rejects(
        settle(track(guard(async () => await append('b')))),
        (err: Error) => (err.cause as NodeJS.ErrnoException).code === 'EPERM',
      );
      assert.strictEqual(attempts(), LOCK_EPERM_RETRIES + 1);
      assert.strictEqual(await testFileContents(), 'a');
    });

    it('should report the elapsed time when EPERM persists on Windows', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      failLockCreationWithEperm(Infinity);
      const guard = util.getLockFileGuard(lockFile);
      const elapsed = ((LOCK_EPERM_RETRIES * LOCK_EPERM_RETRY_DELAY_MS) / 1000).toFixed(1);
      const expected = `after ${elapsed}s (EPERM persisted through ${LOCK_EPERM_RETRIES} retries)`;
      await assert.rejects(settle(track(guard(async () => await append('b')))), (err: Error) => {
        assert.ok(err.message.includes(expected), err.message);
        return true;
      });
    });

    it('should stop retrying EPERM on Windows when the timeout runs out', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      const attempts = failLockCreationWithEperm(Infinity);
      // The timeout ends halfway through the retries. There is one attempt at the start and one after
      // each delay, except the one that would come when the timeout is up.
      const delaysInTimeout = Math.floor(LOCK_EPERM_RETRIES / 2);
      const timeout = (delaysInTimeout * LOCK_EPERM_RETRY_DELAY_MS) / 1000;
      const guard = util.getLockFileGuard(lockFile, {timeout});
      await assert.rejects(
        settle(track(guard(async () => await append('b')))),
        (err: Error) => (err.cause as NodeJS.ErrnoException).code === 'EPERM',
      );
      assert.strictEqual(attempts(), delaysInTimeout);
      assert.strictEqual(await testFileContents(), 'a');
    });

    it('should not take the lock after the timeout while retrying EPERM on Windows', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      // Only the first attempt fails, so a retry after the timeout would take the lock
      const attempts = failLockCreationWithEperm(1);
      const guard = util.getLockFileGuard(lockFile, {timeout: LOCK_EPERM_RETRY_DELAY_MS / 4 / 1000});
      let ran = false;
      await assert.rejects(
        settle(
          track(
            guard(async () => {
              ran = true;
              return await append('b');
            }),
          ),
        ),
        (err: Error) => (err.cause as NodeJS.ErrnoException).code === 'EPERM',
      );
      assert.strictEqual(ran, false);
      assert.strictEqual(attempts(), 1);
      assert.strictEqual(await testFileContents(), 'a');
      assert.strictEqual(await guard.check(), false);
    });

    it('should only count consecutive EPERM errors on Windows', async function () {
      sandbox.stub(os, 'type').returns('Windows_NT');
      const guard = util.getLockFileGuard(lockFile);
      const {release, promise: p1} = await startHeld(guard, async () => append('b'));
      // Each wait sees the lock held (EEXIST), then an EPERM: more than LOCK_EPERM_RETRIES in total
      const epermCount = LOCK_EPERM_RETRIES + 5;
      const attempts = failLockCreationWithEperm(epermCount, {asyncOnly: true});
      const p2 = track(guard(async () => await append('c')));
      await until(() => attempts() >= epermCount, true, p2);
      release();
      assert.strictEqual(await p1, 'b');
      assert.strictEqual(await settle(p2), 'c');
      assert.strictEqual(await testFileContents(), 'abc');
      assert.strictEqual(await guard.check(), false);
    });

    it('should not retry EPERM on other platforms', async function () {
      sandbox.stub(os, 'type').returns('Linux');
      const attempts = failLockCreationWithEperm(Infinity);
      const guard = util.getLockFileGuard(lockFile);
      await assert.rejects(
        guard(async () => await append('b')),
        (err: Error) => (err.cause as NodeJS.ErrnoException).code === 'EPERM',
      );
      assert.strictEqual(attempts(), 1);
      assert.strictEqual(await testFileContents(), 'a');
    });

    it('should still release lock if guarded behavior fails', async function () {
      const guard = util.getLockFileGuard(lockFile);
      const {release, promise: p1} = await startHeld(guard, async () => {
        throw new Error('bad');
      });
      const p2 = track(guard(async () => await append('world')));
      await waitForRetry(p2);
      release();
      await assert.rejects(p1, /bad/);
      assert.strictEqual(await settle(p2), 'world');
      assert.strictEqual(await testFileContents(), 'aworld');
      assert.strictEqual(await guard.check(), false);
    });
  });
});
