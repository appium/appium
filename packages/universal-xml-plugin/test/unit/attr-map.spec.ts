import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {ATTR_MAP, REMOVE_ATTRS} from '../../lib/attr-map.js';
import {getUniversalAttrName} from '../../lib/source.js';
import {entriesOf} from './name-map-entries.js';

describe('ATTR_MAP', function () {
  it('should map each platform-specific attribute name to only one universal name', function () {
    // getUniversalAttrName() returns the first match, so a name listed twice resolves to the wrong one
    const mismatches = entriesOf(ATTR_MAP)
      .map(([universalName, platform, name]) => [
        `${platform}:${name}`,
        getUniversalAttrName(name, platform),
        universalName,
      ])
      .filter(([, actual, expected]) => actual !== expected);
    assert.deepEqual(mismatches, []);
  });

  it('should map accessibility ids and texts of both platforms to the same names', function () {
    assert.equal(getUniversalAttrName('name', 'ios'), 'axId');
    assert.equal(getUniversalAttrName('content-desc', 'android'), 'axId');
    assert.equal(getUniversalAttrName('label', 'ios'), 'text');
    assert.equal(getUniversalAttrName('text', 'android'), 'text');
  });

  it('should not translate attribute names of another platform or unknown names', function () {
    assert.equal(getUniversalAttrName('label', 'android'), null);
    assert.equal(getUniversalAttrName('resource-id', 'ios'), null);
    assert.equal(getUniversalAttrName('label', 'windows'), null);
    assert.equal(getUniversalAttrName('not-a-real-attr', 'android'), null);
  });
});

describe('REMOVE_ATTRS', function () {
  it('should not contain mapped attributes', function () {
    // transformAttrs() checks REMOVE_ATTRS first, so a mapped attribute listed here would be dropped
    const mapped = new Set(entriesOf(ATTR_MAP).map(([, , name]) => name));
    assert.deepEqual(
      REMOVE_ATTRS.filter((attr) => mapped.has(attr)),
      [],
    );
  });
});
