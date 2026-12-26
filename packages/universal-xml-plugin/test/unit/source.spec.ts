import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {transformAttrs, transformChildNodes, transformSourceXml} from '../../lib/source.js';
import {normalizeAttributeValues} from '../../lib/xml.js';
import {FIXTURES, readFixture} from '../fixtures/index.js';

describe('source functions', function () {
  describe('transformSourceXml', function () {
    it('should transform an xml doc based on platform', async function () {
      const {
        xml,
        unknowns: {nodes, attrs},
      } = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios');
      assert.equal(xml, await readFixture(FIXTURES.XML_IOS_TRANSFORMED));
      assert.deepEqual(nodes, []);
      assert.deepEqual(attrs, []);
    });
    it('should transform an xml doc and include index path', async function () {
      const {
        xml,
        unknowns: {nodes, attrs},
      } = await transformSourceXml(await readFixture(FIXTURES.XML_IOS), 'ios', {
        addIndexPath: true,
      });
      assert.equal(xml, await readFixture(FIXTURES.XML_IOS_TRANSFORMED_INDEX_PATH));
      assert.deepEqual(nodes, []);
      assert.deepEqual(attrs, []);
    });
    it('should transform an xml doc and return any unknown nodes or attrs', async function () {
      const {
        xml,
        unknowns: {nodes, attrs},
      } = await transformSourceXml(await readFixture(FIXTURES.XML_IOS_EDGE), 'ios');
      assert.equal(xml, await readFixture(FIXTURES.XML_IOS_EDGE_TRANSFORMED));
      assert.deepEqual(nodes, ['SomeRandoElement']);
      assert.deepEqual(attrs, ['oddAttribute']);
    });
    it('should keep android siblings in the order they have on the device', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_ANDROID_SIBLINGS), 'android');
      assert.equal(xml, await readFixture(FIXTURES.XML_ANDROID_SIBLINGS_TRANSFORMED));
    });
    it('should keep android parents in order when their children have the same universal name', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_ANDROID_NESTED), 'android');
      assert.equal(xml, await readFixture(FIXTURES.XML_ANDROID_NESTED_TRANSFORMED));
    });
    it('should keep ios siblings in the order they have on the device', async function () {
      const {xml} = await transformSourceXml(await readFixture(FIXTURES.XML_IOS_SIBLINGS), 'ios');
      assert.equal(xml, await readFixture(FIXTURES.XML_IOS_SIBLINGS_TRANSFORMED));
    });
    it('should keep attribute values that contain character references or edge spaces', async function () {
      const source = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0" text="Line 1&#10;Line 2&#9;end&#13;" />',
        '  <android.widget.TextView index="1" text=" padded " content-desc="&#x2713; done" />',
        '  <android.widget.TextView index="2" text="&amp;#10; &amp;lt; &lt;b&gt; &quot;q&quot; &apos;s&apos;" />',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android');
      assert.equal(
        xml,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<UI>',
          '  <Text text="Line 1&#10;Line 2&#9;end&#13;"></Text>',
          '  <Text text=" padded " axId="\u2713 done"></Text>',
          '  <Text text="&amp;#10; &amp;lt; &lt;b&gt; &quot;q&quot; &apos;s&apos;"></Text>',
          '</UI>',
        ].join('\n'),
      );
    });
    it('should turn literal tabs and line breaks in attribute values into spaces', async function () {
      const source = [
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0" text="A\tB&#9;C" />',
        '  <android.widget.TextView index="1" text="L1\nL2&#10;L3\r\nL4&#13;" />',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android');
      assert.equal(
        xml,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<UI>',
          '  <Text text="A B&#9;C"></Text>',
          '  <Text text="L1 L2&#10;L3 L4&#13;"></Text>',
          '</UI>',
        ].join('\n'),
      );
    });
    it('should keep U+0085, U+2028 and U+2029 in attribute values', async function () {
      // XML 1.0 has no line-ending rule for these characters, so they are not attribute whitespace.
      // the second node also has a literal tab, so the source goes through the normalization pass
      const source = [
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0" text="A\u0085B&#x85;C" />',
        '  <android.widget.TextView index="1" text="A\u2028B\u2029C\tD" />',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android');
      assert.equal(
        xml,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<UI>',
          '  <Text text="A&#133;B&#133;C"></Text>',
          '  <Text text="A&#8232;B&#8233;C D"></Text>',
          '</UI>',
        ].join('\n'),
      );
    });
    it('should keep text content and CDATA as they are and drop whitespace-only text', async function () {
      const source = [
        '<hierarchy index="0" rotation="0">',
        '  <android.widget.TextView index="0"><![CDATA[ <z> & ]]></android.widget.TextView>',
        '  <android.widget.TextView index="1">&#160;</android.widget.TextView>',
        '  <android.widget.TextView index="2">&#x2003;&#9;</android.widget.TextView>',
        '  <android.widget.TextView index="3"> &lt;a&gt; &amp;#10; </android.widget.TextView>',
        '  <android.widget.TextView index="4">\n    </android.widget.TextView>',
        '</hierarchy>',
      ].join('\n');
      const {xml} = await transformSourceXml(source, 'android');
      assert.equal(
        xml,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<UI>',
          '  <Text> &lt;z&gt; &amp; </Text>',
          '  <Text>\u00a0</Text>',
          '  <Text>\u2003\t</Text>',
          '  <Text> &lt;a&gt; &amp;#10; </Text>',
          '  <Text></Text>',
          '</UI>',
        ].join('\n'),
      );
    });
    it('should keep carriage returns in text content', async function () {
      // a parser turns a literal carriage return into a line feed, so the builder has to write it as
      // a reference. the second source has a literal tab in an attribute value, so it goes through
      // the normalization pass. both have to give the same result
      const nodes = [
        '  <android.widget.TextView index="0">A&#13;B</android.widget.TextView>',
        '  <android.widget.TextView index="1">C&#13;&#10;D&#xD;</android.widget.TextView>',
      ];
      const expected = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<UI>',
        '  <Text>A&#13;B</Text>',
        '  <Text>C&#13;\nD&#13;</Text>',
      ];
      const plain = ['<hierarchy index="0" rotation="0">', ...nodes, '</hierarchy>'].join('\n');
      assert.equal((await transformSourceXml(plain, 'android')).xml, [...expected, '</UI>'].join('\n'));
      const normalized = [
        '<hierarchy index="0" rotation="0">',
        ...nodes,
        '  <android.widget.TextView index="2" text="a\tb" />',
        '</hierarchy>',
      ].join('\n');
      assert.equal(
        (await transformSourceXml(normalized, 'android')).xml,
        [...expected, '  <Text text="a b"></Text>', '</UI>'].join('\n'),
      );
    });
    it('should decode only the entities XML defines', async function () {
      // the second source has a literal tab in an attribute value, so it goes through the
      // normalization pass. both have to give the same result
      const nodes = [
        '  <android.widget.TextView index="0" text="&copy; &nbsp; &#169; &#xA9; &lt;&gt;" />',
        '  <android.widget.TextView index="1">&copy;&nbsp;&#169;</android.widget.TextView>',
      ];
      const expected = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<UI>',
        '  <Text text="&amp;copy; &amp;nbsp; \u00a9 \u00a9 &lt;&gt;"></Text>',
        '  <Text>&amp;copy;&amp;nbsp;\u00a9</Text>',
      ];
      const plain = ['<hierarchy index="0" rotation="0">', ...nodes, '</hierarchy>'].join('\n');
      assert.equal((await transformSourceXml(plain, 'android')).xml, [...expected, '</UI>'].join('\n'));
      const normalized = [
        '<hierarchy index="0" rotation="0">',
        ...nodes,
        '  <android.widget.TextView index="2" text="a\tb" />',
        '</hierarchy>',
      ].join('\n');
      assert.equal(
        (await transformSourceXml(normalized, 'android')).xml,
        [...expected, '  <Text text="a b"></Text>', '</UI>'].join('\n'),
      );
    });
  });
  describe('transformChildNodes', function () {
    it('should loop through child nodes and transform them based on platform', function () {
      const childNodes = [
        {XCUIElementTypeKey: [], ':@': {'@_type': 'XCUIElementTypeKey', '@_name': 'q'}},
        {XCUIElementTypeIcon: []},
        {XCUIElementTypeTab: []},
      ];
      const metadata = {};
      assert.deepEqual(transformChildNodes(childNodes, 'ios', metadata), {
        nodes: new Set(),
        attrs: new Set(),
      });
      assert.deepEqual(childNodes, [{Button: [], ':@': {'@_axId': 'q'}}, {Icon: []}, {Button: []}]);
    });
    it('should leave unknown nodes intact and add them to unknowns list', function () {
      const childNodes = [{XCUIElementTypeIcon: []}, {UnknownThingo: []}, {XCUIElementTypeTab: []}];
      const metadata = {};
      assert.deepEqual(transformChildNodes(childNodes, 'ios', metadata), {
        nodes: new Set(['UnknownThingo']),
        attrs: new Set(),
      });
      assert.deepEqual(childNodes, [{Icon: []}, {UnknownThingo: []}, {Button: []}]);
    });
    it('should leave nodes for other platforms intact and add them to unknowns list', function () {
      const childNodes = [{XCUIElementTypeIcon: []}, {'android.widget.EditText': []}, {XCUIElementTypeTab: []}];
      const metadata = {};
      assert.deepEqual(transformChildNodes(childNodes, 'ios', metadata), {
        nodes: new Set(['android.widget.EditText']),
        attrs: new Set(),
      });
      assert.deepEqual(childNodes, [{Icon: []}, {'android.widget.EditText': []}, {Button: []}]);
    });
    it('should leave text content intact', function () {
      const childNodes = [{'#text': 'hello'}, {XCUIElementTypeTab: []}];
      const metadata = {};
      assert.deepEqual(transformChildNodes(childNodes, 'ios', metadata), {
        nodes: new Set(),
        attrs: new Set(),
      });
      assert.deepEqual(childNodes, [{'#text': 'hello'}, {Button: []}]);
    });
    it('should list each unknown name once on a large tree', function () {
      const cells = Array.from({length: 200000}, (_, i) => ({
        [`com.example.Cell${i % 2}`]: [],
        ':@': {'@_index': String(i), '@_cellId': 'x'},
      }));
      const childNodes = [{'android.widget.FrameLayout': cells, ':@': {'@_index': '0'}}];
      assert.deepEqual(transformChildNodes(childNodes, 'android', {}), {
        nodes: new Set(['com.example.Cell0', 'com.example.Cell1']),
        attrs: new Set(['cellId']),
      });
    });
  });
  describe('normalizeAttributeValues', function () {
    it('should return a source that xmldom cannot parse unchanged', async function () {
      const source = '<a><b t="x\ty" <c/></a>';
      assert.equal(normalizeAttributeValues(source), source);
      await assert.doesNotReject(transformSourceXml(source, 'android'));
    });
    it('should skip a source that only has whitespace references in attribute values', function () {
      // single quotes would come back as double quotes after a DOM pass
      const source = "<a t='x&#9;y&#10;z'/>";
      assert.equal(normalizeAttributeValues(source), source);
    });
    it('should skip a source where only a value ending in "=" comes before a line break', function () {
      // the closing quote of extra="x=" must not be read as the opening quote of another value.
      // a DOM pass would drop the space before '/>'
      const source = '<a>\n  <b extra="x=" />\n  <c t="y" />\n</a>';
      assert.equal(normalizeAttributeValues(source), source);
    });
    it('should still normalize a source with a literal line break in a value', function () {
      const source = '<a>\n  <b extra="x=" />\n  <c t="y\nz" />\n</a>';
      assert.equal(normalizeAttributeValues(source), '<a>\n  <b extra="x="/>\n  <c t="y z"/>\n</a>');
    });
  });
  describe('transformAttrs', function () {
    it('should remove attributes in the REMOVE_ATTRS list', function () {
      const obj: any = {'@_type': 'foo', '@_package': 'yes', '@_class': 'lol'};
      const attrs = Object.keys(obj);
      const unknowns = transformAttrs(obj, attrs, 'ios');
      assert.deepEqual(obj, {});
      assert.deepEqual(unknowns, []);
    });
    it('should translate attributes for the platform', function () {
      const obj: any = {'@_type': 'foo', '@_resource-id': 'someId'};
      const attrs = Object.keys(obj);
      const unknowns = transformAttrs(obj, attrs, 'android');
      assert.deepEqual(obj, {'@_id': 'someId'});
      assert.deepEqual(unknowns, []);
    });
    it('should not translate unknown attributes and return them in the unknowns list', function () {
      const obj: any = {
        '@_type': 'foo',
        '@_resource-id': 'someId',
        '@_rando': 'lorian',
      };
      const attrs = Object.keys(obj);
      const unknowns = transformAttrs(obj, attrs, 'android');
      assert.deepEqual(obj, {'@_id': 'someId', '@_rando': 'lorian'});
      assert.deepEqual(unknowns, ['rando']);
    });
    it('should keep the enabled attribute on both platforms', function () {
      for (const platform of ['ios', 'android']) {
        const obj: any = {'@_enabled': 'false'};
        const unknowns = transformAttrs(obj, Object.keys(obj), platform);
        assert.deepEqual(obj, {'@_enabled': 'false'});
        assert.deepEqual(unknowns, []);
      }
    });
    it('should not translate attributes for a different platform', function () {
      const obj: any = {'@_type': 'foo', '@_resource-id': 'someId'};
      const attrs = Object.keys(obj);
      const unknowns = transformAttrs(obj, attrs, 'ios');
      assert.deepEqual(obj, {'@_resource-id': 'someId'});
      assert.deepEqual(unknowns, ['resource-id']);
    });
  });
});
