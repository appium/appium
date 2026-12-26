import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it} from 'node:test';

import {parseBinary} from 'plist';

import {fs, node, plist, tempDir} from '../../lib/index.js';

const SUPPORT_ROOT = node.getModuleRootSync('@appium/support', import.meta.filename)!;
const binaryPlistPath = path.join(SUPPORT_ROOT, 'test', 'unit', 'assets', 'sample_binary.plist');
const textPlistPath = path.join(SUPPORT_ROOT, 'test', 'unit', 'assets', 'sample_text.plist');

describe('plist', function () {
  it('should parse plist file as binary', async function () {
    const content = await plist.parsePlistFile(binaryPlistPath);
    assert.ok(Object.hasOwn(content, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it(`should return an empty object if file doesn't exist and mustExist is set to false`, async function () {
    const mustExist = false;
    const content = await plist.parsePlistFile('doesntExist.plist', mustExist);
    assert.strictEqual(typeof content, 'object');
    assert.strictEqual(Object.keys(content as object).length, 0);
  });

  it('should write plist file as binary', async function () {
    const plistFile = path.resolve(await tempDir.openDir(), 'sample.plist');
    await fs.copyFile(binaryPlistPath, plistFile);

    const updatedFields = {
      'io.appium.test': true,
    };
    await plist.updatePlistFile(plistFile, updatedFields, true);

    const content = await plist.parsePlistFile(plistFile);
    assert.ok(Object.hasOwn(content, 'io.appium.test'));
  });

  it('should read binary plist', async function () {
    const content = await fs.readFile(binaryPlistPath);
    const object = plist.parsePlist(content);
    assert.ok(Object.hasOwn(object, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it('should read text plist', async function () {
    const content = await fs.readFile(textPlistPath);
    const object = plist.parsePlist(content);
    assert.ok(Object.hasOwn(object, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it('should read text plist from Uint8Array', async function () {
    const content = await fs.readFile(textPlistPath);
    const object = plist.parsePlist(new Uint8Array(content));
    assert.ok(Object.hasOwn(object, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it('should read binary plist from Uint8Array', async function () {
    const content = await fs.readFile(binaryPlistPath);
    const object = plist.parsePlist(new Uint8Array(content));
    assert.ok(Object.hasOwn(object, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it('should read binary plist from ArrayBuffer', async function () {
    const content = await fs.readFile(binaryPlistPath);
    const object = plist.parsePlist(content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength));
    assert.ok(Object.hasOwn(object, 'com.apple.locationd.bundle-/System/Library/PrivateFrameworks/Parsec.framework'));
  });

  it('should parse nested data payload returned from plist parser', function () {
    const innerPayload = plist.createBinaryPlist({answer: 42});
    const outer = plist.createPlist({payload: innerPayload});
    const outerParsed = plist.parsePlist(outer as string);
    const nestedPayload = (outerParsed as {payload: Uint8Array | Buffer | ArrayBuffer}).payload;
    const nestedParsed = plist.parsePlist(nestedPayload);
    assert.deepStrictEqual(nestedParsed, {answer: 42});
  });

  // Downstream consumers (e.g. appium-ios-device/appium-remote-debugger) call
  // Buffer-only methods like `.toString('utf8')` on decoded plist `<data>` values,
  // so binary payloads must keep coming back as real Buffers, not plain Uint8Arrays.
  it('should return top-level binary data as a Buffer after parsing a binary plist', function () {
    const message = JSON.stringify({id: 1, method: 'foo'});
    const bin = plist.createBinaryPlist({WIRMessageDataKey: Buffer.from(message, 'utf8')});
    const parsed = plist.parsePlist(bin) as {WIRMessageDataKey: Buffer};
    assert.ok(Buffer.isBuffer(parsed.WIRMessageDataKey));
    assert.strictEqual(parsed.WIRMessageDataKey.toString('utf8'), message);
  });

  it('should return nested binary data as Buffers after parsing a binary plist', function () {
    const bin = plist.createBinaryPlist({
      __argument: {WIRSocketDataKey: {inner: Buffer.from('nested-data')}},
      list: [Buffer.from('a'), Buffer.from('b')],
    });
    const parsed = plist.parsePlist(bin) as {
      __argument: {WIRSocketDataKey: {inner: Buffer}};
      list: Buffer[];
    };
    assert.ok(Buffer.isBuffer(parsed.__argument.WIRSocketDataKey.inner));
    assert.strictEqual(parsed.__argument.WIRSocketDataKey.inner.toString(), 'nested-data');
    assert.ok(parsed.list.every((item) => Buffer.isBuffer(item)));
    assert.deepStrictEqual(
      parsed.list.map((item) => item.toString()),
      ['a', 'b'],
    );
  });

  it('should return binary data as a Buffer after parsing an xml plist', function () {
    const xml = plist.createPlist({payload: Buffer.from('xml-data')}, false);
    const parsed = plist.parsePlist(xml) as {payload: Buffer};
    assert.ok(Buffer.isBuffer(parsed.payload));
    assert.strictEqual(parsed.payload.toString(), 'xml-data');
  });

  // plist@5 dropped `null` entries entirely from xml `build()` output (previously `<null/>`
  // was preserved) to match Apple's plist DTD, which has no `<null/>` element. This is a
  // known upstream behavior change (not a bug): a `null` dict value disappears along with
  // its key, and a `null` array element is removed, shifting later indices. `createBinaryPlist`
  // is unaffected - it still preserves `null`. Locking this in so a future plist bump doesn't
  // silently change it again.
  it('should drop null dict values when creating an xml plist', function () {
    const xml = plist.createPlist({a: 1, b: null}, false);
    const parsed = plist.parsePlist(xml);
    assert.deepStrictEqual(parsed, {a: 1});
  });

  it('should drop null array elements when creating an xml plist', function () {
    const xml = plist.createPlist({arr: [1, null, 2]}, false);
    const parsed = plist.parsePlist(xml) as {arr: unknown[]};
    assert.deepStrictEqual(parsed.arr, [1, 2]);
  });

  it('should preserve null values when creating a binary plist', function () {
    const bin = plist.createBinaryPlist({a: 1, b: null, arr: [1, null, 2]});
    const parsed = plist.parsePlist(bin);
    assert.deepStrictEqual(parsed, {a: 1, b: null, arr: [1, null, 2]});
  });

  it('should write {UID: n} as a keyed archive UID and read it back', function () {
    const data = {$top: {root: {UID: 1}}, $objects: ['$null', {$class: {UID: 2}}]};
    const bin = plist.createBinaryPlist(data);
    // plist reports real UIDs as CF$UID, while a plain dictionary would keep the UID key
    assert.deepStrictEqual((parseBinary(bin) as typeof data).$top.root, {CF$UID: 1});
    assert.deepStrictEqual(plist.parsePlist(bin), data);
    assert.deepStrictEqual(plist.parseBinaryPlist(bin), [data]);
  });

  it('should read CF$UID as a UID from a binary plist', function () {
    const bin = plist.createBinaryPlist({ref: {CF$UID: 3}});
    assert.deepStrictEqual(plist.parsePlist(bin), {ref: {UID: 3}});
  });

  it('should write a UID that is not an unsigned 32-bit integer as a dictionary', function () {
    for (const UID of [-2, 1.5, 2 ** 32]) {
      const data = {ref: {UID}};
      assert.deepStrictEqual(plist.parsePlist(plist.createBinaryPlist(data)), data);
      assert.deepStrictEqual(plist.parsePlist(plist.createPlist(data)), data);
    }
  });

  it('should parse integers beyond the safe range as numbers', function () {
    const value = 2 ** 60;
    for (const data of [plist.createBinaryPlist({value}), plist.createPlist({value})]) {
      assert.deepStrictEqual(plist.parsePlist(data), {value});
    }
  });

  it('should write {UID: n} as a keyed archive UID into an xml plist', async function () {
    const data = {$top: {root: {UID: 1}}};
    const expected = {$top: {root: {CF$UID: 1}}};
    assert.deepStrictEqual(plist.parsePlist(plist.createPlist(data)), expected);

    const plistFile = path.resolve(await tempDir.openDir(), 'archive.plist');
    await fs.writeFile(plistFile, plist.createBinaryPlist(data));
    await plist.updatePlistFile(plistFile, {}, false);
    assert.deepStrictEqual(await plist.parsePlistFile(plistFile), expected);
  });

  it('should fail to parse input that is neither xml nor an OpenStep dict or array', function () {
    for (const data of ['', '  \n', 'foo', 'foo;', 'foo = bar;', '"foo"', '/* x */', '// error', '/* trunc']) {
      assert.throws(() => plist.parsePlist(data), `${JSON.stringify(data)} must not be parsed`);
      assert.throws(() => plist.parsePlist(Buffer.from(data)));
    }
  });

  it('should parse OpenStep dicts and arrays', function () {
    assert.deepStrictEqual(plist.parsePlist(' {a = 1;}'), {a: '1'});
    assert.deepStrictEqual(plist.parsePlist('(a, b)'), ['a', 'b']);
  });

  it('should parse an xml plist with a string root', function () {
    assert.strictEqual(plist.parsePlist(plist.createPlist('foo' as unknown as object)), 'foo');
  });
});
