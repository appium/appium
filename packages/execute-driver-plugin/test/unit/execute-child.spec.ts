import assert from 'node:assert/strict';
import diagnosticsChannel from 'node:diagnostics_channel';
import {describe, it} from 'node:test';

import {coerceScriptResult, pinServerCertificate} from '../../lib/execute-child.js';

describe('coerceScriptResult', function () {
  it('should return null if the script result refers to itself', function () {
    const result: any = {};
    result.self = result;
    assert.strictEqual(coerceScriptResult(result), null);
  });
});

describe('pinServerCertificate', function () {
  it('should ignore a connection event that has no socket', function () {
    const pin = pinServerCertificate('AA:BB');
    try {
      const channel = diagnosticsChannel.channel('undici:client:connected');
      channel.publish(undefined);
      channel.publish({});
      assert.equal(pin.sawPinnedConnection(), false);
    } finally {
      pin();
    }
  });
});
