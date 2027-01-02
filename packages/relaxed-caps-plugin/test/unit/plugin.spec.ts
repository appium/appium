import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {RelaxedCapsPlugin} from '../../lib/plugin.js';

const STD_CAPS = {
  browserName: 'chrome',
  browserVersion: '89',
  platformName: 'Windows',
};

const MIXED_CAPS = {
  browserName: 'chrome',
  browserVersion: '89',
  platformName: 'Windows',
  automationName: 'XCUITest',
  wdaLaunchTimeout: 12000,
};

const ADJUSTED_CAPS = {
  browserName: 'chrome',
  browserVersion: '89',
  platformName: 'Windows',
  'appium:automationName': 'XCUITest',
  'appium:wdaLaunchTimeout': 12000,
};

const VENDOR_CAPS = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'otherVendor:deviceName': 'iPhone 500',
  platformVersion: 3,
};

const ADJUSTED_VENDOR_CAPS = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'otherVendor:deviceName': 'iPhone 500',
  'appium:platformVersion': 3,
};

describe('relaxed caps plugin', function () {
  let sandbox: sinon.SinonSandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
  });

  const rcp = new RelaxedCapsPlugin('relaxed-caps');

  it('should export the name', function () {
    assert.ok(RelaxedCapsPlugin);
  });

  describe('#fixCapsIfW3C', function () {
    // Bracket notation required to call private method in tests
    /* eslint-disable dot-notation */
    it('should not transform standard caps', function () {
      assert.deepStrictEqual(rcp['fixCapsIfW3C']({alwaysMatch: STD_CAPS}), {alwaysMatch: STD_CAPS});
    });
    it('should transform non-standard caps', function () {
      assert.deepStrictEqual(rcp['fixCapsIfW3C']({alwaysMatch: MIXED_CAPS}), {alwaysMatch: ADJUSTED_CAPS});
    });
    it('should not transform already prefixed caps', function () {
      assert.deepStrictEqual(rcp['fixCapsIfW3C']({firstMatch: [VENDOR_CAPS], alwaysMatch: VENDOR_CAPS}), {
        firstMatch: [ADJUSTED_VENDOR_CAPS],
        alwaysMatch: ADJUSTED_VENDOR_CAPS,
      });
    });
    it('should not transform non-W3C caps', function () {
      assert.deepStrictEqual(rcp['fixCapsIfW3C']({desiredCapabilities: VENDOR_CAPS}), {
        desiredCapabilities: VENDOR_CAPS,
      });
    });
    /* eslint-enable dot-notation */
  });

  describe('#createSession', function () {
    const sessionResult = ['session-id', {}];

    /** Runs the plugin the way the server does: `next` reads the same caps object and takes no arguments */
    async function createSession(caps: any) {
      const driver = {createSession: sandbox.stub()};
      let receivedCaps: unknown;
      const next = sandbox.spy(async () => {
        receivedCaps = structuredClone(caps);
        return sessionResult;
      });
      const result = await rcp.createSession(next, driver, caps);
      return {driver, next, receivedCaps, result};
    }

    it('should work with W3C style caps format', async function () {
      const {receivedCaps} = await createSession({firstMatch: [MIXED_CAPS]});
      assert.deepStrictEqual(receivedCaps, {firstMatch: [ADJUSTED_CAPS]});
    });

    it('should work with multiple firstMatch', async function () {
      const {receivedCaps} = await createSession({firstMatch: [MIXED_CAPS, STD_CAPS, MIXED_CAPS]});
      assert.deepStrictEqual(receivedCaps, {firstMatch: [ADJUSTED_CAPS, STD_CAPS, ADJUSTED_CAPS]});
    });

    it('should work with alwaysMatch', async function () {
      const {receivedCaps} = await createSession({alwaysMatch: MIXED_CAPS});
      assert.deepStrictEqual(receivedCaps, {alwaysMatch: ADJUSTED_CAPS});
    });

    it('should work with alwaysMatch and firstMatch', async function () {
      const {receivedCaps} = await createSession({alwaysMatch: MIXED_CAPS, firstMatch: [MIXED_CAPS]});
      assert.deepStrictEqual(receivedCaps, {alwaysMatch: ADJUSTED_CAPS, firstMatch: [ADJUSTED_CAPS]});
    });

    it('should continue the plugin chain instead of calling the driver directly', async function () {
      const {driver, next, result} = await createSession({alwaysMatch: MIXED_CAPS});
      sinon.assert.calledOnceWithExactly(next);
      sinon.assert.notCalled(driver.createSession);
      assert.strictEqual(result, sessionResult);
    });

    it('should pass invalid caps on unchanged', async function () {
      for (const caps of [undefined, null, 'caps', {desiredCapabilities: VENDOR_CAPS}, {firstMatch: []}]) {
        const {next, receivedCaps} = await createSession(caps);
        sinon.assert.calledOnce(next);
        assert.deepStrictEqual(receivedCaps, caps);
      }
    });
  });
});
