import assert from 'node:assert/strict';
import path from 'node:path';
import {Readable} from 'node:stream';
import {describe, it, type TestContext} from 'node:test';

import {fs} from '../../../lib/index.js';
import {LOCAL_HEADER_SIZE, METHOD_STORED} from '../../../lib/internal/zip-entry-sink.js';
import {type ExtractableEntry, ZipEntryWriter} from '../../../lib/internal/zip-entry-writer.js';
import {extractZipStream} from '../../../lib/internal/zip-stream-parser.js';
import {buildZip, chunked} from '../../zip-builder.js';

function mockWriter(t: TestContext) {
  const writer = new ZipEntryWriter({dir: path.resolve('unused'), fs});
  const detectNaming = t.mock.method(writer, 'detectNaming', async () => undefined);
  const write = t.mock.method(writer, 'write', async (_entry: ExtractableEntry) => undefined);
  t.mock.method(writer, 'folderKey', async (name: string) => writer.pathKey(name));
  const applyMode = t.mock.method(writer, 'applyMode', async () => undefined);
  const convertToSymlinks = t.mock.method(writer, 'convertToSymlinks', async () => undefined);
  return {writer, detectNaming, write, applyMode, convertToSymlinks};
}

describe('extractZipStream()', function () {
  it('should read only the bytes in each Uint8Array view', async function (t) {
    const {writer, write} = mockWriter(t);
    const data = buildZip([{name: 'folder/'}], {comment: 'complete'});
    const padded = new Uint8Array(data.length + 2);
    padded.set(data, 1);

    async function* source() {
      for (let offset = 1; offset <= data.length; offset += 3) {
        yield padded.subarray(offset, Math.min(offset + 3, data.length + 1));
      }
    }

    const result = await extractZipStream(source(), writer, {log: console});

    assert.strictEqual(result.archiveSize, data.length);
    assert.deepStrictEqual(
      write.mock.calls.map(({arguments: [entry]}) => entry.fileName),
      ['folder/'],
    );
  });

  it('should apply only the last mode for a repeated directory after reading the archive', async function (t) {
    const {writer, write, applyMode} = mockWriter(t);
    const data = buildZip([
      {name: 'folder/', mode: 0o40700},
      {name: 'folder/', mode: 0o40755},
    ]);
    let sourceFinished = false;

    async function* source() {
      yield data;
      assert.strictEqual(applyMode.mock.callCount(), 0);
      sourceFinished = true;
    }

    await extractZipStream(source(), writer, {log: console});

    assert.strictEqual(sourceFinished, true);
    assert.deepStrictEqual(
      write.mock.calls.map(({arguments: [entry]}) => entry.mode),
      [0, 0],
    );
    assert.deepStrictEqual(
      applyMode.mock.calls.map((call) => call.arguments),
      [['folder/', 0o40755]],
    );
  });

  it('should not apply central-directory metadata when the archive comment is truncated', async function (t) {
    const {writer, write, applyMode, convertToSymlinks} = mockWriter(t);
    const data = buildZip([{name: 'folder/', mode: 0o40755}], {comment: 'truncated'});
    const source = chunked(data.subarray(0, -1), [5, 3, 7]);

    await assert.rejects(
      extractZipStream(source, writer, {log: console}),
      /Truncated ZIP archive: the end of central directory record is missing/,
    );

    assert.strictEqual(write.mock.callCount(), 1);
    assert.strictEqual(applyMode.mock.callCount(), 0);
    assert.strictEqual(convertToSymlinks.mock.callCount(), 0);
  });

  it('should reject a write failure while waiting for the next source chunk', {timeout: 5000}, async function (t) {
    const {writer} = mockWriter(t);
    const fileName = 'file.txt';
    const content = 'contents';
    const data = buildZip([{name: fileName, data: content, method: METHOD_STORED}]);
    const localRecordEnd = LOCAL_HEADER_SIZE + Buffer.byteLength(fileName) + Buffer.byteLength(content);
    const waitingForRead = Promise.withResolvers<true>();
    const releaseRead = Promise.withResolvers<void>();
    const failWrite = Promise.withResolvers<void>();
    const writeError = new Error('failed to open the entry for writing');

    t.mock.method(writer, 'prepareFile', async (name: string) => ({
      fileName: name,
      dest: name,
      dirPath: '.',
      verifiedDir: {realPath: '.'},
      mode: 0,
    }));
    t.mock.method(writer, 'openPrepared', async () => {
      await failWrite.promise;
      throw writeError;
    });

    async function* chunks() {
      yield data.subarray(0, localRecordEnd);
      waitingForRead.resolve(true);
      await releaseRead.promise;
      yield data.subarray(localRecordEnd);
    }
    const source = chunks();
    const close = t.mock.method(source, 'return');
    t.after(async () => {
      releaseRead.resolve();
      failWrite.resolve();
      await close.mock.calls[0]?.result;
    });
    const failure = assert.rejects(extractZipStream(source, writer, {log: console}), (error) => error === writeError);
    const reading = await Promise.race([
      waitingForRead.promise,
      (async () => {
        await failure;
        return false;
      })(),
    ]);
    assert.strictEqual(reading, true, 'the parser should be waiting for a source chunk');
    failWrite.resolve();

    await failure;

    assert.strictEqual(close.mock.callCount(), 1);
  });

  it(
    'should destroy a stream source that is stalled in a read when a write fails',
    {timeout: 5000},
    async function (t) {
      const {writer} = mockWriter(t);
      const fileName = 'file.txt';
      const content = 'contents';
      const data = buildZip([{name: fileName, data: content, method: METHOD_STORED}]);
      const localRecordEnd = LOCAL_HEADER_SIZE + Buffer.byteLength(fileName) + Buffer.byteLength(content);
      const waitingForRead = Promise.withResolvers<true>();
      const failWrite = Promise.withResolvers<void>();
      const writeError = new Error('failed to open the entry for writing');

      t.mock.method(writer, 'prepareFile', async (name: string) => ({
        fileName: name,
        dest: name,
        dirPath: '.',
        verifiedDir: {realPath: '.'},
        mode: 0,
      }));
      t.mock.method(writer, 'openPrepared', async () => {
        await failWrite.promise;
        throw writeError;
      });

      let reads = 0;
      // Pushes the first local record, then never pushes again, so the next read stays pending
      const source = new Readable({
        highWaterMark: 0,
        read() {
          if (reads++ === 0) {
            this.push(data.subarray(0, localRecordEnd));
          } else {
            waitingForRead.resolve(true);
          }
        },
      });
      t.after(() => {
        failWrite.resolve();
        source.destroy();
      });
      const failure = assert.rejects(extractZipStream(source, writer, {log: console}), (error) => error === writeError);
      const reading = await Promise.race([
        waitingForRead.promise,
        (async () => {
          await failure;
          return false;
        })(),
      ]);
      assert.strictEqual(reading, true, 'the parser should be waiting for a source chunk');
      failWrite.resolve();

      await failure;

      // The stalled read never settles, so only an explicit destroy() releases the stream at this point
      assert.strictEqual(source.destroyed, true);
    },
  );

  it('should reject text chunks and close the source', async function (t) {
    const {writer, detectNaming, write} = mockWriter(t);
    const source = Readable.from(['not a binary chunk']);

    await assert.rejects(extractZipStream(source, writer, {log: console}), {
      name: 'TypeError',
      message: 'The ZIP source must produce binary chunks',
    });

    assert.strictEqual(source.destroyed, true);
    assert.strictEqual(detectNaming.mock.callCount(), 0);
    assert.strictEqual(write.mock.callCount(), 0);
  });
});
