import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile} from 'node:child_process';
import {afterEach, describe, it} from 'node:test';
import {promisify} from 'node:util';

import type {InitialOpts} from '@appium/types';
import {createSandbox} from 'sinon';

import {BaseDriver} from '../../../lib/index.js';

class SlowCommandDriver extends BaseDriver<any> {
  /** Settled by the test to let `slowCommand` finish, instead of waiting for real time. */
  readonly finishSlowCommand = Promise.withResolvers<void>();

  async slowCommand(): Promise<string> {
    await this.finishSlowCommand.promise;
    return 'slow-done';
  }

  async quickCommand(): Promise<string> {
    return 'quick-done';
  }
}

class CustomExemptDriver extends SlowCommandDriver {
  override get queueExemptCommands(): ReadonlySet<string> {
    return new Set([...super.queueExemptCommands, 'quickCommand']);
  }
}

describe('BaseDriver', function () {
  describe('idle timeout cleanup', function () {
    for (const rejection of ["new Error('simulated cleanup failure')", "'simulated cleanup failure'"]) {
      it(`should keep the process alive when cleanup rejects with ${rejection}`, async function () {
        // A separate process proves that no unhandled rejection can terminate other sessions.
        // Everything runs in memory; no devices or network connections are used.
        const moduleUrl = new URL('../../../lib/index.js', import.meta.url).href;
        const {stdout, stderr} = await promisify(execFile)(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `
              import assert from 'node:assert/strict';
              import {BaseDriver} from ${JSON.stringify(moduleUrl)};
              const expired = new BaseDriver();
              const healthy = new BaseDriver();
              expired.sessionId = 'expired-session';
              healthy.sessionId = 'healthy-session';
              expired.newCommandTimeoutMs = 10;
              healthy.newCommandTimeoutMs = 0;
              let shutdowns = 0;
              let cleanups = 0;
              const cleaned = Promise.withResolvers();
              expired.onUnexpectedShutdown(() => shutdowns++);
              expired.deleteSession = async () => { cleanups++; cleaned.resolve(); throw ${rejection}; };
              await expired.startNewCommandTimeout();
              await cleaned.promise;
              // let an unhandled rejection, if any, surface
              await new Promise((resolve) => setImmediate(resolve));
              await new Promise((resolve) => setImmediate(resolve));
              assert.equal(shutdowns, 1);
              assert.equal(cleanups, 1);
              assert.equal(expired.shutdownUnexpectedly, false);
              assert.equal(healthy.sessionId, 'healthy-session');
              await healthy.executeCommand('getStatus');
              console.log('other session remains usable');
              await expired.clearNewCommandTimeout();
              await healthy.clearNewCommandTimeout();
            `,
          ],
          {timeout: 5000},
        );
        assert.match(stdout, /other session remains usable/);
        assert.match(stderr, /simulated cleanup failure/);
      });
    }

    it('should still propagate cleanup failures to callers awaiting shutdown', async function () {
      const driver = new BaseDriver();
      driver.sessionId = 'session';
      const error = new Error('cleanup failed');
      driver.deleteSession = async () => {
        throw error;
      };
      let teardown: Promise<void> | undefined;
      driver.onUnexpectedShutdown((_err, promise) => {
        teardown = promise;
      });
      await assert.rejects(driver.startUnexpectedShutdown(), (actual) => actual === error);
      assert.equal(driver.shutdownUnexpectedly, false);
      assert.ok(teardown);
      await teardown;
    });
  });

  describe('BiDi proxying', function () {
    it('should not proxy and declare no channel by default', function () {
      const driver = new BaseDriver<any>();

      assert.equal(driver.bidiProxyUrl, null);
      assert.equal(driver.bidiProxyChannelKey, null);
    });
  });

  describe('constructor', function () {
    it('should initialize "opts"', function () {
      const driver = new BaseDriver({} as InitialOpts);
      assert.ok(driver.opts);
    });
  });

  describe('executeCommand', function () {
    const sandbox = createSandbox();

    afterEach(function () {
      sandbox.restore();
    });

    it('should run a queued command in its own async context', async function () {
      const storage = new AsyncLocalStorage<{isSensitive: boolean}>();
      const seen: Record<string, boolean | undefined> = {};
      const finishSlow = Promise.withResolvers<void>();
      const driver = Object.assign(new BaseDriver(), {
        async slowCommand() {
          seen.slowCommand = storage.getStore()?.isSensitive;
          await finishSlow.promise;
        },
        async sensitiveCommand() {
          seen.sensitiveCommand = storage.getStore()?.isSensitive;
        },
      });
      // mimic two concurrent requests, each with its own async context
      const request = (cmd: string, isSensitive: boolean) =>
        storage.run({isSensitive}, () => driver.executeCommand(cmd));

      const slow = request('slowCommand', false);
      const sensitive = request('sensitiveCommand', true);
      finishSlow.resolve();
      await Promise.all([slow, sensitive]);

      assert.equal(seen.slowCommand, false);
      assert.equal(seen.sensitiveCommand, true);
    });

    for (const outcome of ['success', 'reject', 'throw', 'shutdown', 'shutdown-throw']) {
      it(`should clean up shutdown monitoring after ${outcome}`, async function () {
        const error = new Error(outcome);
        const driver = Object.assign(new BaseDriver(), {
          monitoredCommand(this: BaseDriver<any>) {
            if (outcome.startsWith('shutdown')) {
              this.eventEmitter.emit('onUnexpectedShutdown', error);
            }
            if (outcome.endsWith('throw')) {
              throw error;
            }
            return outcome === 'reject' ? Promise.reject(error) : Promise.resolve('done');
          },
        });
        driver.sessionId = 'shutdown-monitor-test';
        let timerStarts = 0;
        driver.startNewCommandTimeout = async () => {
          timerStarts++;
        };
        const listenerCount = driver.eventEmitter.listenerCount('onUnexpectedShutdown');
        try {
          const result = driver.executeCommand('monitoredCommand');
          if (outcome === 'success') {
            assert.equal(await result, 'done');
          } else {
            await assert.rejects(result, (actual) => actual === error);
          }
          assert.equal(driver.eventEmitter.listenerCount('onUnexpectedShutdown'), listenerCount);
          assert.equal(timerStarts, outcome.startsWith('shutdown') ? 0 : 1);
        } finally {
          await driver.clearNewCommandTimeout();
        }
      });
    }

    it('should only time out after the last queued command finishes', async function () {
      const driver = new SlowCommandDriver({} as InitialOpts);
      driver.sessionId = 'queued-timeout-test';
      driver.newCommandTimeoutMs = 50;
      const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      // each queued command is finished separately, so the timeout can be checked in between
      const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      let started = 0;
      driver.slowCommand = async () => {
        await gates[started++].promise;
        return 'slow-done';
      };
      const shutdown = new Promise<void>((resolve) => driver.eventEmitter.once('onUnexpectedShutdown', resolve));
      let expired = false;
      void shutdown.then(() => {
        expired = true;
      });
      try {
        const commands = Promise.all([driver.executeCommand('slowCommand'), driver.executeCommand('slowCommand')]);
        await new Promise((resolve) => setImmediate(resolve));
        gates[0].resolve();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(started, 2);
        // the second command is pending, so the timeout must not run, however long it takes
        await clock.tickAsync(200);
        assert.equal(expired, false);
        assert.equal(driver.sessionId, 'queued-timeout-test');

        gates[1].resolve();
        assert.deepEqual(await commands, ['slow-done', 'slow-done']);
        assert.equal(driver.sessionId, 'queued-timeout-test');
        await clock.tickAsync(50);
        await shutdown;
        // The shutdown event is emitted before deleteSession completes.
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(driver.sessionId, null);
      } finally {
        await driver.clearNewCommandTimeout();
      }
    });

    it('should not make getStatus wait behind a command already in the queue', async function () {
      const driver = new SlowCommandDriver({} as InitialOpts);
      const order: string[] = [];

      const slowPromise = driver.executeCommand('slowCommand').then((res) => {
        order.push('slowCommand');
        return res;
      });
      // let the slow command actually start and occupy the queue before requesting status
      await new Promise((resolve) => setImmediate(resolve));

      const status = await driver.executeCommand('getStatus');
      order.push('getStatus');
      assert.deepEqual(status, {});

      driver.finishSlowCommand.resolve();
      assert.equal(await slowPromise, 'slow-done');
      assert.deepEqual(order, ['getStatus', 'slowCommand']);
      await driver.clearNewCommandTimeout();
    });

    it('should make a regular command wait behind a command already in the queue', async function () {
      const driver = new SlowCommandDriver({} as InitialOpts);
      const order: string[] = [];

      const slowPromise = driver.executeCommand('slowCommand').then((res) => {
        order.push('slowCommand');
        return res;
      });
      await new Promise((resolve) => setImmediate(resolve));

      const quick = driver.executeCommand('quickCommand').then((res) => {
        order.push('quickCommand');
        return res;
      });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(order, []);
      driver.finishSlowCommand.resolve();

      assert.equal(await quick, 'quick-done');
      assert.deepEqual(order, ['slowCommand', 'quickCommand']);
      assert.equal(await slowPromise, 'slow-done');
      await driver.clearNewCommandTimeout();
    });

    it('should allow a subclass to add its own queue-exempt commands', async function () {
      const driver = new CustomExemptDriver({} as InitialOpts);
      const order: string[] = [];

      const slowPromise = driver.executeCommand('slowCommand').then((res) => {
        order.push('slowCommand');
        return res;
      });
      await new Promise((resolve) => setImmediate(resolve));

      const quickResult = await driver.executeCommand('quickCommand').then((res) => {
        order.push('quickCommand');
        return res;
      });
      assert.equal(quickResult, 'quick-done');

      driver.finishSlowCommand.resolve();
      assert.equal(await slowPromise, 'slow-done');
      assert.deepEqual(order, ['quickCommand', 'slowCommand']);
      await driver.clearNewCommandTimeout();
    });

    it('should not restart the new command timeout while another command is still in flight', async function () {
      const driver = new SlowCommandDriver({} as InitialOpts);
      driver.newCommandTimeoutMs = 50;
      const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});

      const slowPromise = driver.executeCommand('slowCommand');
      // let slowCommand start and settle in, then run an exempt command while it's still pending
      await new Promise((resolve) => setImmediate(resolve));
      await driver.executeCommand('getStatus');

      // if getStatus wrongly restarted the timer, it would fire (and shut the session down) now
      let expired = false;
      driver.onUnexpectedShutdown(() => {
        expired = true;
      });
      await clock.tickAsync(200);
      assert.equal(expired, false);
      driver.finishSlowCommand.resolve();
      assert.equal(await slowPromise, 'slow-done');
      await driver.clearNewCommandTimeout();
    });

    it('should not arm the idle timer when an unknown command arrives during another command', async function () {
      const driver = new SlowCommandDriver({} as InitialOpts);
      driver.newCommandTimeoutMs = 50;
      const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      let expired = false;
      driver.onUnexpectedShutdown(() => {
        expired = true;
      });

      const slowPromise = driver.executeCommand('slowCommand');
      await new Promise((resolve) => setImmediate(resolve));
      await assert.rejects(driver.executeCommand('notARealCommand'), /not yet been implemented/);
      await clock.tickAsync(200);
      assert.equal(expired, false);

      driver.finishSlowCommand.resolve();
      assert.equal(await slowPromise, 'slow-done');
      await driver.clearNewCommandTimeout();
    });

    it('should arm the idle timer after an unknown command when the driver is idle', async function () {
      const driver = new BaseDriver({} as InitialOpts);
      driver.newCommandTimeoutMs = 30;
      const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      let expired = false;
      driver.onUnexpectedShutdown(() => {
        expired = true;
      });

      await assert.rejects(driver.executeCommand('notARealCommand'), /not yet been implemented/);
      await clock.tickAsync(30);

      assert.equal(expired, true);
      await driver.clearNewCommandTimeout();
    });

    // Node runs a timer after 1ms if its delay is above 2147483647ms.
    // 2147483 is still below that limit and passes without the cap, only 2147484 is above it.
    for (const newCommandTimeout of [2_147_483, 2_147_484]) {
      it(`should not end the session early when newCommandTimeout is ${newCommandTimeout}`, async function () {
        const driver = new BaseDriver({} as InitialOpts);
        const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        await driver.createSession({
          alwaysMatch: {platformName: 'iOS', 'appium:newCommandTimeout': newCommandTimeout},
          firstMatch: [{}],
        });
        const {sessionId} = driver;

        await driver.startNewCommandTimeout();
        await clock.tickAsync(1000);

        assert.equal(driver.sessionId, sessionId);
        await driver.clearNewCommandTimeout();
      });
    }

    it('should warn once when the newCommandTimeout capability is above the longest timer delay', async function () {
      const driver = new BaseDriver({} as InitialOpts);
      const warn = sandbox.stub(driver.log, 'warn');
      await driver.createSession({
        alwaysMatch: {platformName: 'iOS', 'appium:newCommandTimeout': 2_592_000},
        firstMatch: [{}],
      });
      await driver.executeCommand('getTimeouts');
      await driver.executeCommand('getTimeouts');
      await driver.clearNewCommandTimeout();

      const warnings = warn.args.filter(([message]) => /new command timeout of 2592000 seconds/.test(String(message)));
      assert.equal(warnings.length, 1);
    });

    it('should warn when the command timeout is set above the longest timer delay', async function () {
      const driver = new BaseDriver({} as InitialOpts);
      const warn = sandbox.stub(driver.log, 'warn');

      driver.setNewCommandTimeout(2_147_483_647);
      assert.equal(warn.callCount, 0);

      driver.setNewCommandTimeout(2_592_000_000);
      assert.equal(warn.callCount, 1);
      assert.match(String(warn.firstCall.args[0]), /new command timeout of 2592000 seconds.*about 24\.86 days/);
    });

    it('should end the session at the longest timer delay when the command timeout is above it', async function () {
      const driver = new BaseDriver({} as InitialOpts);
      driver.sessionId = 'long-timeout-test';
      const clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});

      await driver.executeCommand('timeouts', 'command', 2_592_000_000);
      await clock.tickAsync(2_147_483_646);
      assert.equal(driver.sessionId, 'long-timeout-test');
      assert.equal((await driver.getTimeouts()).command, 2_592_000_000);

      await clock.tickAsync(1);
      assert.equal(driver.sessionId, null);
    });
  });
});
