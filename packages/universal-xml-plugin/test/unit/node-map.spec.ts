import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import NODE_MAP from '../../lib/node-map.js';
import {getUniversalNodeName} from '../../lib/source.js';
import {entriesOf} from './name-map-entries.js';

describe('NODE_MAP', function () {
  it('should map each platform-specific node name to only one universal name', function () {
    // getUniversalNodeName() returns the first match, so a name listed twice resolves to the wrong one
    const mismatches = entriesOf(NODE_MAP)
      .map(([universalName, platform, name]) => [
        `${platform}:${name}`,
        getUniversalNodeName(name, platform),
        universalName,
      ])
      .filter(([, actual, expected]) => actual !== expected);
    assert.deepEqual(mismatches, []);
  });

  it('should group equivalent native controls under one universal name', function () {
    assert.equal(getUniversalNodeName('XCUIElementTypeRadioButton', 'ios'), 'Button');
    assert.equal(getUniversalNodeName('android.widget.ImageButton', 'android'), 'Button');
    assert.equal(getUniversalNodeName('XCUIElementTypeOther', 'ios'), 'Element');
    assert.equal(getUniversalNodeName('AppiumAUT', 'ios'), 'UI');
    assert.equal(getUniversalNodeName('hierarchy', 'android'), 'UI');
  });

  it('should not translate node names of another platform or unknown names', function () {
    assert.equal(getUniversalNodeName('XCUIElementTypeButton', 'android'), null);
    assert.equal(getUniversalNodeName('android.widget.Button', 'ios'), null);
    assert.equal(getUniversalNodeName('XCUIElementTypeButton', 'windows'), null);
    assert.equal(getUniversalNodeName('NotARealName', 'ios'), null);
  });
});
