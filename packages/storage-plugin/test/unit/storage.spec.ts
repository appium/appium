import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, afterEach, before, beforeEach, describe, it, mock} from 'node:test';

import {fs, logger, tempDir} from '@appium/support';
import {errors, getResponseForW3CError} from 'appium/driver.js';
import type {WebSocket} from 'ws';

import {Storage, StorageArgumentError, validateStorageItemName} from '../../lib/storage.js';

const log = logger.getLogger();

describe('storage', function () {
  let tmpRoot: string | undefined;
  let storage: Storage | null;
  let storageRoot: string | undefined;

  before(async function () {
    tmpRoot = await tempDir.openDir();
  });

  after(async function () {
    if (tmpRoot && (await fs.exists(tmpRoot))) {
      await fs.rimraf(tmpRoot);
    }
  });

  beforeEach(async function () {
    storageRoot = await tempDir.openDir();
  });

  afterEach(async function () {
    if (storage) {
      await storage.reset();
      storage = null;
    }
    if (storageRoot && (await fs.exists(storageRoot))) {
      await fs.rimraf(storageRoot);
      storageRoot = undefined;
    }
  });

  it('should be initially empty', async function () {
    storage = new Storage(storageRoot!, false, false, log);
    const files = await storage.list();
    assert.strictEqual(files.length, 0);
    assert.strictEqual(await storage.delete('foo'), false);
  });

  it('should reset all files if shouldPreserveFiles is not requested', async function () {
    const name = 'foo.bar';
    const tmpName = 'bar.baz.filepart';
    await fs.writeFile(path.join(storageRoot!, name), Buffer.alloc(1));
    await fs.writeFile(path.join(storageRoot!, tmpName), Buffer.alloc(1));
    storage = new Storage(storageRoot!, true, false, log);
    const files = await storage.list();
    assert.strictEqual(files.length, 1);
    await storage.reset();
    assert.strictEqual(await fs.exists(path.join(storageRoot!, name)), false);
    assert.strictEqual(await fs.exists(path.join(storageRoot!, tmpName)), false);
  });

  it('should only reset partial files if shouldPreserveFiles requested', async function () {
    const name = 'foo.bar';
    const tmpName = 'bar.baz.filepart';
    await fs.writeFile(path.join(storageRoot!, name), Buffer.alloc(1));
    await fs.writeFile(path.join(storageRoot!, tmpName), Buffer.alloc(1));
    storage = new Storage(storageRoot!, true, true, log);
    let files = await storage.list();
    assert.strictEqual(files.length, 1);
    await storage.reset();
    files = await storage.list();
    assert.strictEqual(files.length, 1);
    assert.strictEqual(await fs.exists(path.join(storageRoot!, tmpName)), false);
  });

  it('should perform basic operations', async function () {
    storage = new Storage(storageRoot!, false, false, log);
    const name = 'foo.bar';
    const size = 1 * 1024 * 1024;
    await addFileToStorage(name, size);
    let files = await storage.list();
    assert.notStrictEqual(files.length, 0);
    assert.strictEqual(files[0].name, name);
    assert.strictEqual(files[0].size, size);
    assert.strictEqual(files[0].path, path.join(storageRoot!, name));
    assert.strictEqual(await storage.delete(name), true);
    files = await storage.list();
    assert.strictEqual(files.length, 0);
  });

  it('should be reset and preserve the root', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const name = 'foo.bar';
    const size = 1 * 1024 * 1024;
    await addFileToStorage(name, size);
    await storage.reset();
    const files = await storage.list();
    assert.strictEqual(files.length, 0);
    assert.strictEqual(await fs.exists(storageRoot!), true);
  });

  it('should be reset and preserve items', async function () {
    storage = new Storage(storageRoot!, false, true, log);
    const name = 'foo.bar';
    const size = 1 * 1024 * 1024;
    await addFileToStorage(name, size);
    await storage.reset();
    const files = await storage.list();
    assert.notStrictEqual(files.length, 0);
    assert.strictEqual(await fs.exists(storageRoot!), true);
  });

  for (const name of ['app.filepart', 'app.FILEPART', 'app.FilePart']) {
    it(`should reject reserved storage name ${name} before writing`, async function () {
      storage = new Storage(storageRoot!, true, true, log);
      await assert.rejects(
        storage.add({name, sha1: 'da39a3ee5e6b4b0d3255bfef95601890afd80709'}, Readable.from([])),
        StorageArgumentError,
      );
      assert.deepEqual(await fs.readdir(storageRoot!), []);
    });
  }

  it('should reject invalid or path-traversing names in delete() without deleting outside root', async function () {
    const outsideFile = path.join(path.dirname(storageRoot!), `outside-${Date.now()}.txt`);
    await fs.writeFile(outsideFile, 'keep');
    storage = new Storage(storageRoot!, true, false, log);
    try {
      await assert.rejects(storage.delete(`../${path.basename(outsideFile)}`), StorageArgumentError);
      await assert.rejects(storage.delete('.'), StorageArgumentError);
      assert.strictEqual(await fs.exists(outsideFile), true);
      assert.strictEqual(await fs.exists(storageRoot!), true);
    } finally {
      await fs.rimraf(outsideFile);
    }
  });

  it('should close destination stream and clean up .filepart when source stream errors', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const createdStreams: ReturnType<typeof fs.createWriteStream>[] = [];
    const origCreateWriteStream = fs.createWriteStream.bind(fs);
    const spy = mock.method(fs, 'createWriteStream', (...args: Parameters<typeof fs.createWriteStream>) => {
      const ws = origCreateWriteStream(...args);
      createdStreams.push(ws);
      return ws;
    });
    const streamError = new Error('upload interrupted');
    const failingSource = new Readable({
      read() {
        this.push(Buffer.from('partial'));
        process.nextTick(() => this.destroy(streamError));
      },
    });
    try {
      await assert.rejects(
        storage.add({name: 'broken.apk', sha1: 'a'.repeat(40)}, failingSource),
        (err: unknown) => err === streamError,
      );
      assert.strictEqual(createdStreams.length, 1);
      assert.strictEqual(createdStreams[0].closed, true);
      assert.deepEqual(await fs.readdir(storageRoot!), []);
    } finally {
      spy.mock.restore();
    }
  });

  it('should close destination stream and clean up .filepart when WebSocket upload errors', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const createdStreams: ReturnType<typeof fs.createWriteStream>[] = [];
    const origCreateWriteStream = fs.createWriteStream.bind(fs);
    const spy = mock.method(fs, 'createWriteStream', (...args: Parameters<typeof fs.createWriteStream>) => {
      const ws = origCreateWriteStream(...args);
      createdStreams.push(ws);
      return ws;
    });
    const wsError = new Error('websocket interrupted');
    const fakeWs = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;
    try {
      const addPromise = storage.add({name: 'broken-ws.apk', sha1: 'a'.repeat(40)}, fakeWs);
      setImmediate(() => {
        fakeWs.emit('message', Buffer.from('partial'));
        fakeWs.emit('error', wsError);
      });
      await assert.rejects(addPromise, (err: unknown) => err === wsError);
      assert.strictEqual(createdStreams.length, 1);
      assert.strictEqual(createdStreams[0].closed, true);
      assert.deepEqual(await fs.readdir(storageRoot!), []);
    } finally {
      spy.mock.restore();
    }
  });

  it('should flush all queued WebSocket chunks before finalizing the uploaded file', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const chunks = Array.from({length: 8}, (_, i) => Buffer.alloc(64 * 1024, i + 1));
    const fullData = Buffer.concat(chunks);
    const expectedSha1 = createHash('sha1').update(fullData).digest('hex');
    const fakeWs = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;

    const addPromise = storage.add({name: 'large-ws.bin', sha1: expectedSha1}, fakeWs);
    setImmediate(() => {
      for (const chunk of chunks) {
        fakeWs.emit('message', chunk);
      }
    });
    await addPromise;

    const savedPath = path.join(storageRoot!, 'large-ws.bin');
    assert.strictEqual((await fs.stat(savedPath)).size, fullData.length);
    assert.strictEqual(await fs.hash(savedPath), expectedSha1);
  });

  it('should accept Buffer[] and ArrayBuffer RawData chunks in WebSocket uploads', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const partA = Buffer.from('hello ');
    const partB = Buffer.from('buffer-array ');
    const partC = Buffer.from('and-arraybuffer');
    const arrayBuf = partC.buffer.slice(partC.byteOffset, partC.byteOffset + partC.byteLength);
    const fullData = Buffer.concat([partA, partB, partC]);
    const expectedSha1 = createHash('sha1').update(fullData).digest('hex');
    const fakeWs = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;

    const addPromise = storage.add({name: 'rawdata-ws.bin', sha1: expectedSha1}, fakeWs);
    setImmediate(() => {
      fakeWs.emit('message', [partA, partB]);
      fakeWs.emit('message', arrayBuf);
    });
    await addPromise;

    const savedPath = path.join(storageRoot!, 'rawdata-ws.bin');
    assert.strictEqual((await fs.stat(savedPath)).size, fullData.length);
    assert.strictEqual(await fs.hash(savedPath), expectedSha1);
  });

  it('should filter .filepart files case-insensitively in list()', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    await fs.writeFile(path.join(storageRoot!, 'visible.apk'), Buffer.alloc(1));
    await fs.writeFile(path.join(storageRoot!, 'partial.FILEPART'), Buffer.alloc(1));

    const files = await storage.list();
    assert.deepEqual(
      files.map((item) => item.name),
      ['visible.apk'],
    );
  });

  it('should isolate upload locks per Storage root instance', async function () {
    const secondRoot = await tempDir.openDir();
    const secondStorage = new Storage(secondRoot, true, false, log);
    storage = new Storage(storageRoot!, true, false, log);
    const payload = Buffer.from('concurrent-ok');
    const expectedSha1 = createHash('sha1').update(payload).digest('hex');
    const ws1 = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;
    const ws2 = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;
    try {
      const p1 = storage.add({name: 'same.apk', sha1: expectedSha1}, ws1);
      const p2 = secondStorage.add({name: 'same.apk', sha1: expectedSha1}, ws2);
      setImmediate(() => {
        ws1.emit('message', payload);
        ws2.emit('message', payload);
      });
      await Promise.all([p1, p2]);
      assert.strictEqual(await fs.hash(path.join(storageRoot!, 'same.apk')), expectedSha1);
      assert.strictEqual(await fs.hash(path.join(secondRoot, 'same.apk')), expectedSha1);
    } finally {
      await fs.rimraf(secondRoot);
    }
  });

  it('should reject concurrent WebSocket uploads to the same root across Storage instances', async function () {
    const firstStorage = new Storage(storageRoot!, true, false, log);
    const secondStorage = new Storage(storageRoot!, true, false, log);
    const payload = Buffer.from('same-root-payload');
    const expectedSha1 = createHash('sha1').update(payload).digest('hex');
    let closedWithCode: number | undefined;
    const ws1 = Object.assign(new EventEmitter(), {close: () => {}}) as unknown as WebSocket;
    const ws2 = Object.assign(new EventEmitter(), {
      close: (code?: number) => {
        closedWithCode = code;
      },
    }) as unknown as WebSocket;

    const p1 = firstStorage.add({name: 'same.apk', sha1: expectedSha1}, ws1);
    await assert.rejects(secondStorage.add({name: 'SAME.APK', sha1: expectedSha1}, ws2), (err: unknown) => {
      assert.ok(err instanceof StorageArgumentError);
      assert.match((err as Error).message, /already in progress/);
      return true;
    });
    assert.strictEqual(closedWithCode, 1013);

    setImmediate(() => {
      ws1.emit('message', payload);
    });
    await p1;
    assert.strictEqual(await fs.hash(path.join(storageRoot!, 'same.apk')), expectedSha1);
  });

  it('should keep a WebSocket error handler until close after upload settles', async function () {
    storage = new Storage(storageRoot!, true, false, log);
    const payload = Buffer.from('late-ws-error-payload');
    const expectedSha1 = createHash('sha1').update(payload).digest('hex');
    const fakeWs = Object.assign(new EventEmitter(), {
      readyState: 1,
      close: () => {},
    }) as unknown as WebSocket;

    const addPromise = storage.add({name: 'late-error.bin', sha1: expectedSha1}, fakeWs);
    setImmediate(() => {
      fakeWs.emit('message', payload);
    });
    await addPromise;

    assert.doesNotThrow(() => fakeWs.emit('error', new Error('late socket error')));
    fakeWs.emit('close');
    assert.strictEqual(fakeWs.listenerCount('error'), 0);
  });

  describe('validateStorageItemName', function () {
    it('should allow the reserved suffix inside a name', function () {
      assert.doesNotThrow(() => validateStorageItemName('app.filepart.apk'));
    });
    it('should accept valid file names', function () {
      assert.doesNotThrow(() => validateStorageItemName('foo.bar'));
      assert.doesNotThrow(() => validateStorageItemName('foo-bar_baz'));
    });

    it('should reject names that must be sanitized', function () {
      assert.throws(
        () => validateStorageItemName('foo/bar'),
        (err: unknown) => {
          assert.ok(err instanceof StorageArgumentError);
          assert.strictEqual(
            (err as Error).message,
            "The provided name value 'foo/bar' must be a valid file name. Did you mean 'foo_bar'?",
          );
          return true;
        },
      );
    });

    it('should reject empty file names', function () {
      assert.throws(
        () => validateStorageItemName(''),
        (err: unknown) => {
          assert.ok(err instanceof StorageArgumentError);
          assert.strictEqual((err as Error).message, "The provided file name '' must not be empty");
          return true;
        },
      );
    });

    it('should reject file names starting with a dot', function () {
      for (const name of ['.env', '.DS_Store']) {
        assert.throws(
          () => validateStorageItemName(name),
          (err: unknown) => {
            assert.ok(err instanceof StorageArgumentError);
            assert.strictEqual((err as Error).message, `The provided file name '${name}' must not start with a dot`);
            return true;
          },
        );
      }
    });

    it('should be reported as a W3C invalid argument', function () {
      try {
        validateStorageItemName('foo/bar');
        assert.fail('expected validateStorageItemName to throw');
      } catch (err) {
        assert.ok(err instanceof errors.InvalidArgumentError);
        const [status, body] = getResponseForW3CError(err);
        assert.strictEqual(status, 400);
        assert.strictEqual(body.value.error, 'invalid argument');
      }
    });
  });

  async function addFileToStorage(name: string, size: number): Promise<string> {
    const dummyPath = path.join(tmpRoot!, name);
    await fs.writeFile(dummyPath, Buffer.alloc(size));
    const sha1 = await fs.hash(dummyPath);
    await storage!.add({name, sha1}, fs.createReadStream(dummyPath));
    return dummyPath;
  }
});
