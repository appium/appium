import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {BaseDriver} from '@appium/base-driver';
import type {AppiumServer} from '@appium/types';
import type {SinonFakeTimers, SinonStub} from 'sinon';
import {createSandbox} from 'sinon';

import {AppiumDriver} from '../../../lib/appium.js';
import {AppiumMainRunner} from '../../../lib/bootstrap/appium-main-runner.js';

describe('AppiumMainRunner', function () {
  describe('signal handling', function () {
    const sandbox = createSandbox();
    let clock: SinonFakeTimers;
    let exit: SinonStub;
    let close: SinonStub;

    beforeEach(function () {
      clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      exit = sandbox.stub(process, 'exit');
      close = sandbox.stub().resolves();
      sandbox.stub(process, 'setMaxListeners');
    });

    afterEach(function () {
      sandbox.restore();
    });

    function sendSignal(shutdownTimeout: number, deleteSession: () => Promise<void>) {
      const appium = new AppiumDriver({} as any);
      const session = new BaseDriver({} as any);
      session.sessionId = 'foo';
      sandbox.stub(session, 'deleteSession').callsFake(deleteSession);
      appium.sessions.foo = session as any;
      const once = sandbox.stub(process, 'once');
      (new AppiumMainRunner() as any).attachSignalHandlers(appium, {close} as unknown as AppiumServer, shutdownTimeout);
      once.withArgs('SIGTERM').firstCall.args[1]();
    }

    it('should exit after the shutdown timeout if a session cannot be deleted', async function () {
      sendSignal(5000, () => new Promise(() => {}));
      await clock.tickAsync(4999);
      assert.strictEqual(exit.callCount, 0);
      await clock.tickAsync(1);
      assert.strictEqual(exit.callCount, 1);
    });

    it('should use one timeout for the sessions and the connections', async function () {
      close.returns(new Promise(() => {}));
      sendSignal(5000, () => new Promise((resolve) => setTimeout(resolve, 4000)));
      await clock.tickAsync(4000);
      assert.strictEqual(close.callCount, 1);
      assert.strictEqual(exit.callCount, 0);
      await clock.tickAsync(1000);
      assert.strictEqual(exit.callCount, 1);
    });

    it('should not wait for the sessions if the timeout is zero', async function () {
      sendSignal(0, () => new Promise(() => {}));
      await new Promise((resolve) => setImmediate(resolve));
      assert.strictEqual(close.callCount, 1);
      assert.strictEqual(exit.callCount, 1);
    });
  });
});
