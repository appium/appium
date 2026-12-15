import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import sinon from 'sinon';

import {
  configureDriverFeatures,
  configureGlobalFeatures,
  type InsecureFeaturesHost,
} from '../../lib/insecure-features.js';
import {log as logger} from '../../lib/logger.js';

describe('insecure features', function () {
  let sandbox: sinon.SinonSandbox;
  let infoStub: sinon.SinonStub;

  function createHost(
    args: InsecureFeaturesHost['args'],
    installedExtensions?: Record<string, {automationName?: string}>,
  ): InsecureFeaturesHost {
    return {
      args,
      log: {info: sandbox.spy(), warn: sandbox.spy()},
      driverConfig: installedExtensions ? {installedExtensions} : undefined,
      relaxedSecurityEnabled: false,
      allowInsecure: [],
      denyInsecure: [],
    };
  }

  function loggedFeatures(): string[] {
    return infoStub.args.map(([msg]) => String(msg).trim());
  }

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    infoStub = sandbox.stub(logger, 'info');
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('configureGlobalFeatures', function () {
    for (const option of ['allowInsecure', 'denyInsecure'] as const) {
      for (const feature of ['adb_shell', ':adb_shell', '*:', ':']) {
        it(`should reject '${feature}' in ${option}`, function () {
          const host = createHost({[option]: ['*:ok', feature]});
          assert.throws(
            () => configureGlobalFeatures.call(host),
            (err: Error) => {
              assert.match(err.message, /^The full feature name must include both/);
              assert.ok(err.message.endsWith(`Got '${feature}' instead`));
              return true;
            },
          );
        });
      }
    }

    it('should accept a feature name that contains a colon', function () {
      const host = createHost({allowInsecure: ['*:foo:bar']});
      configureGlobalFeatures.call(host);
      assert.deepEqual(host.allowInsecure, ['*:foo:bar']);
      assert.ok(loggedFeatures().includes('*:foo:bar'));
    });

    it('should only log the features that apply to all drivers', function () {
      const host = createHost({allowInsecure: ['*:foo', 'uiautomator2:bar'], denyInsecure: ['*:baz', 'xcuitest:qux']});
      configureGlobalFeatures.call(host);
      const logged = loggedFeatures();
      assert.ok(logged.includes('*:foo'));
      assert.ok(logged.includes('*:baz'));
      assert.ok(!logged.includes('uiautomator2:bar'));
      assert.ok(!logged.includes('xcuitest:qux'));
    });
  });

  describe('configureDriverFeatures', function () {
    it('should only apply wildcard features to a driver without a known automationName', function () {
      const host = createHost({}, {});
      host.allowInsecure = ['*:foo', 'fake:bar'];
      host.denyInsecure = ['*:baz', 'fake:qux'];
      const driver: any = {};
      configureDriverFeatures.call(host, driver, 'fake');
      assert.deepEqual(driver.allowInsecure, ['*:foo']);
      assert.deepEqual(driver.denyInsecure, ['*:baz']);
      sinon.assert.notCalled(host.log.warn as sinon.SinonSpy);
    });

    it('should not touch the driver if no feature applies to it', function () {
      const host = createHost({}, {fake: {automationName: 'Fake'}});
      host.allowInsecure = ['other:foo'];
      host.denyInsecure = ['other:bar'];
      const driver: any = {};
      configureDriverFeatures.call(host, driver, 'fake');
      assert.deepEqual(driver, {});
    });
  });
});
