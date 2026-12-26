import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {fromCfUidDeep, toCfUidDeep} from '../../../lib/internal/plist-values.js';

describe('internal/plist-values', function () {
  it('should convert shared nodes once', function () {
    const shared = [{CF$UID: 1}];
    const result = fromCfUidDeep([shared, shared]) as unknown[];
    assert.deepStrictEqual(result[0], [{UID: 1}]);
    assert.strictEqual(result[0], result[1]);
  });

  it('should keep the identity of unchanged values', function () {
    const value = {a: [{b: 1}]};
    assert.strictEqual(toCfUidDeep(value), value);
  });
});
