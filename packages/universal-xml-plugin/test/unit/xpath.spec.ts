import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {transformSourceXml} from '../../lib/source.js';
import {getNodeAttrVal, runQuery, transformQuery} from '../../lib/xpath.js';
import {FIXTURES, readFixture} from '../fixtures/index.js';

describe('xpath functions', function () {
  describe('runQuery', function () {
    it('should run an xpath query on an XML string and return nodes', async function () {
      assert.equal(runQuery('//*', await readFixture(FIXTURES.XML_IOS)).length, 31);
      assert.equal(runQuery('//XCUIElementTypeTextField', await readFixture(FIXTURES.XML_IOS)).length, 1);
    });
    it('should throw an invalid selector error for a malformed query', async function () {
      const xml = await readFixture(FIXTURES.XML_IOS);
      assert.throws(() => runQuery('//XCUIElementTypeTextField[', xml), {
        name: 'InvalidSelectorError',
        message: /Invalid XPath selector: \/\/XCUIElementTypeTextField\[$/,
      });
    });
    it('should include the reason in the error when the xpath library gives one', async function () {
      const xml = await readFixture(FIXTURES.XML_IOS);
      assert.throws(() => runQuery('//*[foo()]', xml), {
        name: 'InvalidSelectorError',
        message: /Invalid XPath selector: \/\/\*\[foo\(\)\] \(Unknown function foo\)$/,
      });
    });
  });
  describe('transformQuery', function () {
    it('should transform a query into a single new query', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      assert.equal(
        transformQuery('//TextInput', xml, false),
        '/*[1]/*[1]/*[1]/*[2]/*[1]/*[1]/*[1]/*[1]/*[1]/*[1]/*[2]/*[1]/*[1]/*[1]',
      );
    });
    it('should transform a query into a multiple new queries if asked', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      assert.equal(transformQuery('//Window', xml, true), '/*[1]/*[1] | /*[1]/*[2]');
    });
    it('should skip nodes that have no index path', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      // the ios root node is not part of the hierarchy the driver queries, so it cannot be located
      assert.equal(transformQuery('//UI', xml, false), null);
      assert.equal(transformQuery('//UI', xml, true), null);
    });
    it('should keep the ios root out of a union query', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      const branches = transformQuery('//*', xml, true)?.split(' | ') ?? [];
      // the App node below the root is the first thing the driver can actually match
      assert.equal(branches[0], '/*[1]');
      assert.equal(branches.length, runQuery('//*', xml).length - 1);
    });
    it('should match attribute values that contain line breaks or edge spaces', async function () {
      const source = [
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0" text="Line 1&#10;Line 2" />',
        '  <android.widget.TextView index="1" text=" padded " />',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
      assert.equal(transformQuery('//Text[@text="Line 1\nLine 2"]', xml, false), '/*[1]/*[1]');
      assert.equal(transformQuery('//Text[@text=" padded "]', xml, false), '/*[1]/*[2]');
    });
    it('should match literal tabs and line breaks in attribute values as spaces', async function () {
      const source = [
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0" text="A\tB" />',
        '  <android.widget.TextView index="1" text="A&#9;B" />',
        '  <android.widget.TextView index="2" text="L1\nL2" />',
        '  <android.widget.TextView index="3" text="L1&#10;L2" />',
        '  <android.widget.TextView index="4" text="L1\r\nL2" />',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
      assert.equal(transformQuery('//Text[@text="A B"]', xml, false), '/*[1]/*[1]');
      assert.equal(transformQuery('//Text[@text="A\tB"]', xml, false), '/*[1]/*[2]');
      assert.equal(transformQuery('//Text[@text="L1 L2"]', xml, true), '/*[1]/*[3] | /*[1]/*[5]');
      assert.equal(transformQuery('//Text[@text="L1\nL2"]', xml, false), '/*[1]/*[4]');
    });
    it('should match U+0085, U+2028 and U+2029 in attribute values as themselves', async function () {
      for (const sep of ['\u0085', '\u2028', '\u2029']) {
        const ref = `&#x${sep.charCodeAt(0).toString(16)};`;
        const source = [
          '<hierarchy index="0" rotation="0">',
          `  <android.widget.TextView index="0" text="A${ref}B" />`,
          `  <android.widget.TextView index="1" text="A${sep}B" />`,
          '  <android.widget.TextView index="2" text="A B" />',
          '</hierarchy>',
        ].join('\n');
        const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
        assert.equal(transformQuery(`//Text[@text="A${sep}B"]`, xml, true), '/*[1]/*[1] | /*[1]/*[2]');
        assert.equal(transformQuery('//Text[@text="A B"]', xml, true), '/*[1]/*[3]');
        // the original source is matched the same way
        assert.equal(runQuery(`//*[@text="A${sep}B"]`, source).length, 2);
      }
    });
    it('should resolve positions and sibling axes in the android device order', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_ANDROID_SIBLINGS), 'android', {
        addIndexPath: true,
      });
      // the children are Cancel, Title, Share and OK, so Share is the second button and comes
      // right after Title
      assert.equal(transformQuery('//Button[2]', xml, false), '/*[1]/*[1]/*[3]');
      assert.equal(transformQuery('//Button[last()]', xml, false), '/*[1]/*[1]/*[4]');
      assert.equal(transformQuery('//Text[@text="Title"]/following-sibling::*[1]', xml, false), '/*[1]/*[1]/*[3]');
    });
    it('should return the first match in device order across nested parents', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_ANDROID_NESTED), 'android', {
        addIndexPath: true,
      });
      // a FrameLayout, a LinearLayout holding Sign in and a FrameLayout holding Help all become View,
      // so the first Button in the source is Sign in
      assert.equal(transformQuery('//Button', xml, false), '/*[1]/*[2]/*[1]');
      assert.equal(transformQuery('//View[3]/Button', xml, false), '/*[1]/*[3]/*[1]');
      assert.equal(transformQuery('//Button', xml, true), '/*[1]/*[2]/*[1] | /*[1]/*[3]/*[1]');
    });
    it('should locate android nodes by their position when the device left out a hidden sibling', async function () {
      const source = await readFixture(FIXTURES.XML_ANDROID_HIDDEN_SIBLINGS);
      const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
      // the server leaves invisible children out of the source but keeps the accessibility index of
      // the others, so Share (index 2) and OK (index 3) are the second and third nodes in the source
      const share = transformQuery('//Button[2]', xml, false);
      const ok = transformQuery('//Button[last()]', xml, false);
      assert.equal(share, '/*[1]/*[1]/*[2]');
      assert.equal(ok, '/*[1]/*[1]/*[3]');
      // the driver runs the translated query against the same source, so it has to find the same node
      assert.equal(runQuery(share!, source)[0].getAttribute('content-desc'), 'Share');
      assert.equal(runQuery(ok!, source)[0].getAttribute('text'), 'OK');
    });
    it('should not count processing instructions as sibling nodes', async function () {
      const source =
        '<hierarchy index="0" class="hierarchy"><?pi target="x"?>' +
        '<android.widget.Button index="0" class="android.widget.Button" text="A"/>' +
        '<android.widget.Button index="1" class="android.widget.Button" text="B"/></hierarchy>';
      const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
      const second = transformQuery('//Button[2]', xml, false);
      assert.equal(second, '/*[1]/*[2]');
      assert.equal(runQuery(second!, source)[0].getAttribute('text'), 'B');
    });
    it('should resolve sibling axes in the ios device order', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS_SIBLINGS), 'ios', {
        addIndexPath: true,
      });
      assert.equal(transformQuery('//Text[@text="Title"]/following-sibling::*[1]', xml, false), '/*[1]/*[1]/*[3]');
      assert.equal(transformQuery('//Text[@text="Title"]/preceding-sibling::*[1]', xml, false), '/*[1]/*[1]/*[1]');
    });
    it('should return null for queries that dont find anything', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      assert.equal(transformQuery('//blah', xml, false), null);
    });
    it('should skip non-element nodes returned by xpath queries', async function () {
      const source =
        '<hierarchy index="0" class="hierarchy">' +
        '<android.widget.Button index="0" class="android.widget.Button" text="OK">OK</android.widget.Button>' +
        '</hierarchy>';
      const {xml} = await transformSourceXml(source, 'android', {addIndexPath: true});
      assert.equal(transformQuery('//Button/@text', xml, false), null);
      assert.equal(transformQuery('//Button/@text', xml, true), null);
      assert.equal(transformQuery('//Button/text()', xml, false), null);
      assert.equal(transformQuery('/', xml, false), null);
      assert.equal(transformQuery('//Button/@text | //Button', xml, true), '/*[1]/*[1]');
      assert.equal(transformQuery('//node()', xml, true), '/*[1] | /*[1]/*[1]');
    });
  });
  describe('getNodeAttrVal', function () {
    it('should get the attribute for a node', async function () {
      const node = runQuery('//XCUIElementTypeTextField', await readFixture(FIXTURES.XML_IOS))[0];
      assert.equal(getNodeAttrVal(node, 'name'), 'username');
    });
    it('should throw an error if the attr does not exist', async function () {
      const node = runQuery('//XCUIElementTypeTextField', await readFixture(FIXTURES.XML_IOS))[0];
      assert.throws(() => getNodeAttrVal(node, 'foo'));
    });
  });
});
