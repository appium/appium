import assert from 'node:assert/strict';
import http from 'node:http';
import net, {type AddressInfo} from 'node:net';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {inspect, promisify} from 'node:util';
import {gzip} from 'node:zlib';

import sinon from 'sinon';

import {fs, tempDir} from '../../lib/index.js';
import log from '../../lib/logger.js';
import {
  checkPortStatus,
  downloadFile,
  formatHostnameForUrl,
  getFreePort,
  NoFreePortError,
  uploadFile,
} from '../../lib/net.js';
import {bypassProxyForLocalServers, setEnv} from '../helpers.js';

const FILE_BYTES = 100;

async function receiveUpload(run: (url: string) => Promise<void>): Promise<{
  headerLength: number | undefined;
  received: number;
  contentType: string | undefined;
}> {
  let headerLength: string | undefined;
  let received = 0;
  let contentType: string | undefined;
  const server = http.createServer((req, res) => {
    headerLength = req.headers['content-length'];
    contentType = req.headers['content-type'];
    req.on('data', (chunk) => {
      received += chunk.length;
    });
    req.on('end', () => {
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const {port} = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/upload`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
  return {
    headerLength: headerLength === undefined ? undefined : Number(headerLength),
    received,
    contentType,
  };
}

describe('net', function () {
  let restoreProxySettings: () => void;

  before(function () {
    restoreProxySettings = bypassProxyForLocalServers();
  });

  after(function () {
    restoreProxySettings();
  });

  describe('formatHostnameForUrl', function () {
    for (const [hostname, expected] of [
      ['::1', '[::1]'],
      ['::', '[::]'],
      ['2001:db8::1', '[2001:db8::1]'],
      ['::ffff:192.0.2.1', '[::ffff:192.0.2.1]'],
      ['[::1]', '[::1]'],
      ['127.0.0.1', '127.0.0.1'],
      ['localhost', 'localhost'],
      ['example.com', 'example.com'],
      ['', ''],
    ]) {
      it(`should format ${JSON.stringify(hostname)} idempotently`, function () {
        const result = formatHostnameForUrl(hostname);
        assert.equal(result, expected);
        assert.equal(formatHostnameForUrl(result), expected);
      });
    }
  });

  describe('uploadFile()', function () {
    it('should accept remote URLs typed as strings', function () {
      const upload = (remoteUri: string) =>
        uploadFile('/path/to/local/file', remoteUri, {
          method: 'PUT',
          headers: {'content-type': 'video/mp4'},
        });

      assert.strictEqual(typeof upload, 'function');
    });

    describe('HTTP upload', function () {
      let tmpDir: string;
      let localPath: string;

      before(async function () {
        tmpDir = await tempDir.openDir();
        localPath = path.join(tmpDir, 'payload.bin');
        await fs.writeFile(localPath, Buffer.alloc(FILE_BYTES, 0x61));
      });

      after(async function () {
        await fs.rimraf(tmpDir);
      });

      it('should send a complete multipart body when fileFieldName is omitted', async function () {
        const {headerLength, received, contentType} = await receiveUpload((url) =>
          uploadFile(localPath, url, {isMetered: false}),
        );
        assert.match(String(contentType), /multipart\/form-data/i);
        assert.ok(received > FILE_BYTES);
        assert.strictEqual(headerLength, received);
      });

      it('should send a complete multipart body when fileFieldName is set', async function () {
        const {headerLength, received, contentType} = await receiveUpload((url) =>
          uploadFile(localPath, url, {isMetered: false, fileFieldName: 'file'}),
        );
        assert.match(String(contentType), /multipart\/form-data/i);
        assert.ok(received > FILE_BYTES);
        assert.strictEqual(headerLength, received);
      });

      it('should reach the local server even if a proxy is configured in the environment', async function () {
        // nothing listens there, so a proxied request would fail
        const restoreEnv = setEnv({http_proxy: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1'});
        try {
          const {received} = await receiveUpload((url) =>
            uploadFile(localPath, url, {isMetered: false, fileFieldName: ''}),
          );
          assert.strictEqual(received, FILE_BYTES);
        } finally {
          restoreEnv();
        }
      });

      // any falsy fileFieldName is documented as a raw upload, so it must carry Content-Length
      it('should send a raw body with Content-Length when fileFieldName is null', async function () {
        const {headerLength, received, contentType} = await receiveUpload((url) =>
          uploadFile(localPath, url, {
            isMetered: false,
            fileFieldName: null as unknown as string,
          }),
        );
        assert.doesNotMatch(String(contentType ?? ''), /multipart\/form-data/i);
        assert.strictEqual(received, FILE_BYTES);
        assert.strictEqual(headerLength, FILE_BYTES);
      });

      it('should send a raw body when fileFieldName is empty', async function () {
        const {headerLength, received, contentType} = await receiveUpload((url) =>
          uploadFile(localPath, url, {isMetered: false, fileFieldName: ''}),
        );
        assert.doesNotMatch(String(contentType ?? ''), /multipart\/form-data/i);
        assert.strictEqual(received, FILE_BYTES);
        assert.strictEqual(headerLength, FILE_BYTES);
      });

      it('should not mutate caller uploadOptions or headers on raw uploads', async function () {
        const headers = Object.freeze({'X-Trace-Id': 'trace-1', 'content-length': 999});
        const options = Object.freeze({isMetered: false, fileFieldName: '', headers});
        const {headerLength, received} = await receiveUpload((url) => uploadFile(localPath, url, options));
        assert.strictEqual(received, FILE_BYTES);
        assert.strictEqual(headerLength, FILE_BYTES);
        assert.deepStrictEqual(headers, {'X-Trace-Id': 'trace-1', 'content-length': 999});
        assert.strictEqual(options.headers, headers);
      });

      it('should redact embedded URL credentials in metered info logs and unsupported protocol errors', async function () {
        const infoSpy = sinon.spy(log, 'info');
        try {
          await receiveUpload((url) => {
            const credentialedUrl = url.replace('http://', 'http://alice:secret-pass@');
            return uploadFile(localPath, credentialedUrl, {isMetered: true});
          });
          assert.ok(infoSpy.called);
          for (const call of infoSpy.getCalls()) {
            const msg = call.args.map(String).join(' ');
            assert.equal(msg.includes('alice'), false, msg);
            assert.equal(msg.includes('secret-pass'), false, msg);
          }
        } finally {
          infoSpy.restore();
        }

        await assert.rejects(
          uploadFile(localPath, 'ftp://alice:secret-pass@example.com/upload', {isMetered: false}),
          (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /Unsupported remote protocol/);
            assert.equal(err.message.includes('alice'), false, err.message);
            assert.equal(err.message.includes('secret-pass'), false, err.message);
            return true;
          },
        );
      });

      it('should redact scheme-less URLs with @ and S3 presigned query params in errors and logs', async function () {
        await assert.rejects(
          uploadFile(localPath, 'alice:secret@example.com/up', {isMetered: false}),
          (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.equal(err.message.includes('alice'), false, err.message);
            assert.equal(err.message.includes('secret'), false, err.message);
            return true;
          },
        );

        const infoSpy = sinon.spy(log, 'info');
        try {
          await receiveUpload((url) =>
            uploadFile(localPath, `${url}?X-Amz-Signature=sig-secret&X-Amz-Security-Token=tok-secret`, {
              isMetered: true,
            }),
          );
          assert.ok(infoSpy.called);
          for (const call of infoSpy.getCalls()) {
            const msg = call.args.map(String).join(' ');
            assert.equal(msg.includes('sig-secret'), false, msg);
            assert.equal(msg.includes('tok-secret'), false, msg);
          }
        } finally {
          infoSpy.restore();
        }
      });

      it('should redact credentials in ERR_INVALID_URL errors when inspected', async function () {
        await assert.rejects(
          uploadFile(localPath, 'http://alice:pa#ss@host/a?token=query-secret', {isMetered: false}),
          (err: unknown) => {
            assert.ok(err instanceof TypeError);
            const typedErr = err as TypeError & {code?: string; input?: string};
            assert.equal(typedErr.code, 'ERR_INVALID_URL');
            assert.equal(typedErr.input, 'http://host/a?token=<redacted>');
            const inspected = inspect(err, {depth: null});
            for (const secret of ['alice', 'pa#ss', 'query-secret']) {
              assert.equal(inspected.includes(secret), false, inspected);
            }
            return true;
          },
        );
      });
    });
  });

  describe('downloadFile()', function () {
    let tmpDir: string;

    before(async function () {
      tmpDir = await tempDir.openDir();
    });

    after(async function () {
      await fs.rimraf(tmpDir);
    });

    it('should preserve a directory and its contents when the destination cannot be opened', async function () {
      const directory = path.join(tmpDir, 'existing-directory');
      await fs.mkdir(directory);
      const existingFile = path.join(directory, 'keep.txt');
      await fs.writeFile(existingFile, 'keep me');
      await assert.rejects(
        withServer(
          (res) => res.end('download'),
          (url) => downloadFile(url, directory, {isMetered: false}),
        ),
        /EISDIR/,
      );
      assert.equal(await fs.readFile(existingFile, 'utf8'), 'keep me');
    });

    it('should save a complete body', async function () {
      const body = Buffer.from('plain body');
      const dstPath = path.join(tmpDir, 'plain.bin');
      await withServer(
        (res) => {
          res.writeHead(200, {'Content-Type': 'text/plain', 'Content-Length': String(body.length)});
          res.end(body);
        },
        async (url) => {
          await downloadFile(url, dstPath, {isMetered: false});
        },
      );
      assert.deepEqual(await fs.readFile(dstPath), body);
    });

    it('should save a decompressed body with a compressed Content-Length', async function () {
      const body = Buffer.from('compressible download payload '.repeat(100));
      const compressed = await promisify(gzip)(body);
      const dstPath = path.join(tmpDir, 'compressed.bin');
      await withServer(
        (res) => {
          res.writeHead(200, {'Content-Encoding': 'gzip', 'Content-Length': String(compressed.length)});
          res.end(compressed);
        },
        (url) => downloadFile(url, dstPath, {isMetered: false}),
      );
      assert.deepEqual(await fs.readFile(dstPath), body);
    });

    it('should still reject and remove a truncated compressed download', async function () {
      const compressed = await promisify(gzip)(Buffer.from('compressed payload '.repeat(100)));
      const dstPath = path.join(tmpDir, 'truncated-compressed.bin');
      await assert.rejects(
        withServer(
          (res) => {
            res.writeHead(200, {'Content-Encoding': 'gzip', 'Content-Length': String(compressed.length)});
            // cut the connection once the partial body has been flushed
            res.write(compressed.subarray(0, -4), () => res.destroy());
          },
          (url) => downloadFile(url, dstPath, {isMetered: false}),
        ),
        /download the file/,
      );
      assert.equal(await fs.exists(dstPath), false);
    });

    it('should not leave a file behind when the request fails', async function () {
      const dstPath = path.join(tmpDir, 'missing.bin');
      await assert.rejects(
        withServer(
          (res) => {
            res.writeHead(404, {'Content-Type': 'text/plain', 'Content-Length': '9'});
            res.end('not found');
          },
          (url) => downloadFile(url, dstPath, {isMetered: false}),
        ),
        /404/,
      );
      assert.strictEqual(await fs.exists(dstPath), false);
    });

    it('should close the file and not leave it behind when the response stream fails', async function () {
      const dstPath = path.join(tmpDir, 'partial.bin');
      const originalCreateWriteStream = fs.createWriteStream;
      const writers: ReturnType<typeof fs.createWriteStream>[] = [];
      fs.createWriteStream = ((...args: Parameters<typeof fs.createWriteStream>) => {
        const writer = originalCreateWriteStream(...args);
        writers.push(writer);
        return writer;
      }) as typeof fs.createWriteStream;
      try {
        await assert.rejects(
          withServer(
            (res) => {
              res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': '1000'});
              res.flushHeaders();
              res.write(Buffer.alloc(20, 1), () => res.destroy());
            },
            (url) => downloadFile(url, dstPath, {isMetered: false}),
          ),
          /download the file/,
        );
      } finally {
        fs.createWriteStream = originalCreateWriteStream;
      }
      assert.strictEqual(writers.length, 1);
      assert.strictEqual(writers[0].closed, true);
      assert.strictEqual(await fs.exists(dstPath), false);
    });

    it('should redact embedded URL credentials in metered debug logs and failure errors', async function () {
      const dstPath = path.join(tmpDir, 'redacted.bin');
      const debugSpy = sinon.spy(log, 'debug');
      try {
        await withServer(
          (res) => {
            res.writeHead(200, {'Content-Type': 'text/plain'});
            res.end('ok');
          },
          (url) => {
            const credentialedUrl = url.replace('http://', 'http://alice:secret-pass@');
            return downloadFile(credentialedUrl, dstPath, {isMetered: true});
          },
        );
        for (const call of debugSpy.getCalls()) {
          const msg = call.args.map(String).join(' ');
          assert.equal(msg.includes('alice'), false, msg);
          assert.equal(msg.includes('secret-pass'), false, msg);
        }
      } finally {
        debugSpy.restore();
      }

      const missingPath = path.join(tmpDir, 'redacted-missing.bin');
      const expectedBasic = Buffer.from('alice:secret-pass').toString('base64');
      await assert.rejects(
        withServer(
          (res) => {
            res.writeHead(404, {'Content-Type': 'text/plain'});
            res.end('not found');
          },
          (url) => {
            const credentialedUrl = `${url.replace('http://', 'http://alice:secret-pass@')}?token=query-secret`;
            return downloadFile(credentialedUrl, missingPath, {
              isMetered: false,
              headers: {Authorization: 'Bearer bearer-secret'},
            });
          },
        ),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /Cannot download the file/);
          assert.equal(err.message.includes('alice'), false, err.message);
          assert.equal(err.message.includes('secret-pass'), false, err.message);
          assert.equal(err.message.includes('query-secret'), false, err.message);
          assert.equal(err.message.includes('bearer-secret'), false, err.message);
          const inspected = inspect(err, {depth: null});
          for (const secret of ['alice', 'secret-pass', expectedBasic, 'query-secret', 'bearer-secret']) {
            assert.equal(inspected.includes(secret), false, inspected);
          }
          const cause = (err as Error & {cause?: {status?: number; code?: string; response?: {status?: number}}}).cause;
          assert.ok(cause);
          assert.equal(cause.response?.status, 404);
          assert.equal(cause.status, 404);
          assert.equal(typeof cause.code, 'string');
          return true;
        },
      );

      await assert.rejects(
        downloadFile('http://alice:pa#ss@host/a?token=query-secret', path.join(tmpDir, 'unparseable.bin'), {
          isMetered: false,
        }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /Cannot download the file/);
          assert.equal(err.message.includes('alice'), false, err.message);
          assert.equal(err.message.includes('pa#ss'), false, err.message);
          assert.equal(err.message.includes('query-secret'), false, err.message);
          const inspected = inspect(err, {depth: null});
          for (const secret of ['alice', 'pa#ss', 'query-secret']) {
            assert.equal(inspected.includes(secret), false, inspected);
          }
          const cause = (err as Error & {cause?: TypeError & {code?: string; input?: string}}).cause;
          assert.ok(cause instanceof TypeError);
          assert.equal(cause.code, 'ERR_INVALID_URL');
          assert.equal(cause.input, 'http://host/a?token=<redacted>');
          return true;
        },
      );
    });

    it('should destroy the response stream when a non-2xx download rejects', {timeout: 5000}, async function () {
      const dstPath = path.join(tmpDir, 'error-stream.bin');
      let resolveResponseClosed!: () => void;
      const responseClosed = new Promise<void>((resolve) => {
        resolveResponseClosed = resolve;
      });
      const server = http.createServer((_req, res) => {
        res.once('close', () => resolveResponseClosed());
        res.writeHead(500, {'Content-Type': 'text/plain'});
        res.flushHeaders();
        res.write('partial error body');
      });
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const {port} = server.address() as AddressInfo;
      try {
        await assert.rejects(downloadFile(`http://127.0.0.1:${port}/error-stream`, dstPath, {isMetered: false}), /500/);
        await responseClosed;
        assert.strictEqual(await fs.exists(dstPath), false);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});

async function withServer(
  respond: (res: http.ServerResponse) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((_req, res) => {
    respond(res);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const {port} = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/file`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe('port helpers', () => {
  type Listener = {port: number; close: () => Promise<void>};

  async function listen(port = 0): Promise<Listener> {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
    return {
      port: (server.address() as AddressInfo).port,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  // Listens on `count` consecutive ports starting from an OS-assigned one
  async function listenRun(count: number): Promise<Listener[]> {
    for (;;) {
      const first = await listen();
      const run = [first];
      try {
        for (let i = 1; i < count && first.port + i <= 65535; i++) {
          run.push(await listen(first.port + i));
        }
        if (run.length === count) {
          return run;
        }
      } catch {
        // a neighbor port is taken, retry from another base
      }
      await Promise.all(run.map((l) => l.close()));
    }
  }

  it('getFreePort returns a bindable port', async () => {
    const port = await getFreePort();
    assert.ok(Number.isInteger(port) && port > 0);
    assert.equal(await checkPortStatus(port), 'closed');
    const bound = await listen(port);
    try {
      assert.equal(bound.port, port);
      assert.equal(await checkPortStatus(port), 'open');
    } finally {
      await bound.close();
    }
  });

  it('checkPortStatus reports open for a listening port', async () => {
    const busy = await listen();
    try {
      assert.equal(await checkPortStatus(busy.port), 'open');
    } finally {
      await busy.close();
    }
    assert.equal(await checkPortStatus(busy.port), 'closed');
  });

  it('checkPortStatus accepts host and timeoutMs options', async () => {
    const busy = await listen();
    try {
      assert.equal(await checkPortStatus(busy.port, {host: '127.0.0.1', timeoutMs: 1000}), 'open');
    } finally {
      await busy.close();
    }
  });

  it('checkPortStatus rejects invalid ports', async () => {
    await assert.rejects(checkPortStatus(0), RangeError);
    await assert.rejects(checkPortStatus(70000), RangeError);
  });

  it('getFreePort returns the first free port of a range', async () => {
    const run = await listenRun(4);
    const [first, second, third, fourth] = run;
    try {
      await Promise.all([third.close(), fourth.close()]);
      assert.equal(await getFreePort({port: [first.port, fourth.port]}), third.port);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  it('getFreePort includes the last port of a range', async () => {
    const run = await listenRun(3);
    const last = run[2];
    try {
      await last.close();
      assert.equal(await getFreePort({port: [run[0].port, last.port]}), last.port);
    } finally {
      await Promise.all(run.slice(0, 2).map((l) => l.close()));
    }
  });

  it('getFreePort throws if the range is exhausted', async () => {
    const busy = await listen();
    try {
      await assert.rejects(getFreePort({port: [busy.port, busy.port]}), (err: unknown) => {
        assert.ok(err instanceof NoFreePortError);
        assert.equal(err.startPort, busy.port);
        assert.equal(err.endPort, busy.port);
        assert.match(err.message, /No free port available/);
        return true;
      });
    } finally {
      await busy.close();
    }
  });

  it('getFreePort accepts a single port', async () => {
    const free = await getFreePort({host: '127.0.0.1'});
    assert.equal(await getFreePort({port: free}), free);
    const busy = await listen();
    try {
      await assert.rejects(getFreePort({port: busy.port}), NoFreePortError);
    } finally {
      await busy.close();
    }
  });

  it('getFreePort treats a port held on all interfaces as busy', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', () => resolve()));
    try {
      const {port} = server.address() as AddressInfo;
      await assert.rejects(getFreePort({port}), NoFreePortError);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('getFreePort rejects invalid ranges', async () => {
    await assert.rejects(getFreePort({port: [5000, 4000]}), RangeError);
    await assert.rejects(getFreePort({port: [0, 10]}), RangeError);
    await assert.rejects(getFreePort({port: 0}), RangeError);
  });
});
