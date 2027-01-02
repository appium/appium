import assert from 'node:assert/strict';
import {createReadStream, createWriteStream} from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {inspect} from 'node:util';

import axios, {AxiosError} from 'axios';
import sinon from 'sinon';

import {fs, tempDir} from '../../../lib/index.js';
import {
  closeStream,
  DEFAULT_TIMEOUT_MS,
  redactUrl,
  sanitizeHttpError,
  toAxiosAuth,
  uploadFileToHttp,
  type AuthLike,
  type HttpUploadParams,
} from '../../../lib/internal/http-upload.js';

const FILE_CONTENT = '{"payload":true}';
// bounds the tests which wait for a stream or a server, so a regression fails instead of hanging
const TEST_TIMEOUT = 10000;

interface ReceivedRequest {
  method: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** Starts a local server which records every request and answers with the given status */
async function startServer(status = 201, respond = true) {
  const requests: ReceivedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({method: req.method, headers: req.headers, body: Buffer.concat(chunks)});
      if (respond) {
        res.writeHead(status);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const {port} = server.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/upload`),
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Parses a received multipart body with the native WHATWG parser */
async function parseForm({headers, body}: ReceivedRequest): Promise<FormData> {
  return await new Response(new Uint8Array(body), {
    headers: {'content-type': String(headers['content-type'])},
  }).formData();
}

function makeLog() {
  return {debug: sinon.spy(), info: sinon.spy()};
}

describe('http-upload', function () {
  describe('redactUrl', function () {
    it('should strip username and password from URL and string inputs', function () {
      const input = new URL('http://alice:secret@127.0.0.1:8080/upload?x=1');
      assert.equal(redactUrl(input), 'http://127.0.0.1:8080/upload?x=1');
      assert.equal(input.username, 'alice');
      assert.equal(input.password, 'secret');
      assert.equal(redactUrl('http://alice:secret@127.0.0.1:8080/upload?x=1'), 'http://127.0.0.1:8080/upload?x=1');
    });

    it('should strip username-only and password-only credentials', function () {
      assert.equal(redactUrl('http://alice@127.0.0.1/upload'), 'http://127.0.0.1/upload');
      assert.equal(redactUrl('http://:secret@127.0.0.1/upload'), 'http://127.0.0.1/upload');
    });

    it('should leave credential-free string URLs and unparseable strings unchanged', function () {
      assert.equal(redactUrl('http://example.com'), 'http://example.com');
      assert.equal(redactUrl('not a url'), 'not a url');
    });

    it('should redact unparseable URLs containing @ while preserving the scheme', function () {
      assert.equal(redactUrl('http://alice:pa#ss@host/a'), 'http://host/a');
      assert.equal(redactUrl('http://alice:pa#ss@host/a?token=secret-tok#frag'), 'http://host/a?token=<redacted>#frag');
    });

    it('should redact scheme-less inputs containing @', function () {
      assert.equal(redactUrl('alice:secret@example.com/up'), 'example.com/up');
      assert.equal(
        redactUrl('alice:secret@example.com/up?api_key=k123&keep=1'),
        'example.com/up?api_key=<redacted>&keep=1',
      );
    });

    it('should redact sensitive query parameters without encoding <redacted>', function () {
      const presigned =
        'https://bucket.s3.amazonaws.com/app.apk?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIASECRET%2F2027&X-Amz-Signature=sig123&X-Amz-Security-Token=tok456&keep=yes#frag';
      assert.equal(
        redactUrl(presigned),
        'https://bucket.s3.amazonaws.com/app.apk?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=<redacted>&X-Amz-Signature=<redacted>&X-Amz-Security-Token=<redacted>&keep=yes#frag',
      );
      assert.equal(
        redactUrl('https://example.com/file?token=my-secret&ok=1'),
        'https://example.com/file?token=<redacted>&ok=1',
      );
    });

    it('should preserve legitimate @ characters in URL paths', function () {
      assert.equal(redactUrl('https://example.com/@alice/app.apk?ok=1'), 'https://example.com/@alice/app.apk?ok=1');
    });

    it('should redact credentials and sensitive query params on non-http schemes such as ftp://', function () {
      assert.equal(
        redactUrl('ftp://alice:secret@ftp.example.com/file.zip?token=ftp-tok&mode=bin'),
        'ftp://ftp.example.com/file.zip?token=<redacted>&mode=bin',
      );
    });
  });

  describe('sanitizeHttpError', function () {
    it('should redact input and stack on ERR_INVALID_URL errors', function () {
      let invalidUrlError: unknown;
      try {
        new URL('http://alice:pa#ss@host/a?token=query-secret');
      } catch (err) {
        invalidUrlError = err;
      }
      const sanitized = sanitizeHttpError(invalidUrlError) as TypeError & {code?: string; input?: string};
      assert.ok(sanitized instanceof TypeError);
      assert.equal(sanitized.code, 'ERR_INVALID_URL');
      assert.equal(sanitized.input, 'http://host/a?token=<redacted>');
      const inspected = inspect(sanitized, {depth: null});
      for (const secret of ['alice', 'pa#ss', 'query-secret']) {
        assert.equal(inspected.includes(secret), false, inspected);
      }
    });
  });

  describe('toAxiosAuth', function () {
    const valid: [string, AuthLike, {username: string; password: string}][] = [
      ['user/pass', {user: 'alice', pass: 'secret'}, {username: 'alice', password: 'secret'}],
      ['username/password', {username: 'alice', password: 'secret'}, {username: 'alice', password: 'secret'}],
      [
        'username/password over user/pass',
        {username: 'axios', password: 'new', user: 'legacy', pass: 'old'},
        {username: 'axios', password: 'new'},
      ],
    ];
    for (const [name, auth, expected] of valid) {
      it(`should map ${name} credentials to {username, password}`, function () {
        assert.deepEqual(toAxiosAuth(auth), expected);
      });
    }

    const invalid: [string, unknown][] = [
      [
        'a non-plain object',
        new (class {
          user = 'alice';
          pass = 'secret';
        })(),
      ],
      ['no credentials', undefined],
      ['a missing password', {user: 'alice'}],
      ['an empty password', {user: 'alice', pass: ''}],
      ['an empty user', {user: '', pass: 'secret'}],
      ['a non-string user', {user: 42, pass: 'secret'}],
      ['a non-string password', {user: 'alice', pass: 42}],
    ];
    for (const [name, auth] of invalid) {
      it(`should return null for ${name}`, function () {
        assert.equal(toAxiosAuth(auth as AuthLike), null);
      });
    }
  });

  describe('closeStream', {timeout: TEST_TIMEOUT}, function () {
    let tmpDir: string;

    before(async function () {
      tmpDir = await tempDir.openDir();
    });

    after(async function () {
      await fs.rimraf(tmpDir);
    });

    it('should destroy an open stream and resolve only after it is closed', async function () {
      const stream = createWriteStream(path.join(tmpDir, 'open.bin'));
      await new Promise((resolve) => stream.once('open', resolve));
      assert.equal(stream.closed, false);
      await closeStream(stream);
      assert.equal(stream.destroyed, true);
      assert.equal(stream.closed, true);
    });

    // a closed stream never emits 'close' again, so waiting for it would hang until the test timeout
    it('should resolve at once for an already closed stream', {timeout: 1000}, async function () {
      const stream = createWriteStream(path.join(tmpDir, 'closed.bin'));
      await new Promise((resolve) => stream.end(resolve));
      await new Promise((resolve) => stream.once('close', resolve));
      await closeStream(stream);
    });
  });

  describe('uploadFileToHttp', {timeout: TEST_TIMEOUT}, function () {
    let tmpDir: string;
    let jsonPath: string;

    before(async function () {
      tmpDir = await tempDir.openDir();
      jsonPath = path.join(tmpDir, 'payload.json');
      await fs.writeFile(jsonPath, FILE_CONTENT);
    });

    after(async function () {
      await fs.rimraf(tmpDir);
    });

    async function upload(
      options: HttpUploadParams,
      {
        localPath = jsonPath,
        status = 201,
        credentials,
      }: {localPath?: string; status?: number; credentials?: {username?: string; password?: string}} = {},
    ) {
      const server = await startServer(status);
      const url = new URL(server.url);
      if (credentials) {
        url.username = credentials.username ?? '';
        url.password = credentials.password ?? '';
      }
      const log = makeLog();
      try {
        await uploadFileToHttp({localPath, url, options, log});
      } finally {
        await server.close();
      }
      assert.equal(server.requests.length, 1);
      return {request: server.requests[0], log, url: server.url};
    }

    describe('multipart body', function () {
      it('should POST the file in a "file" part with its name and MIME type by default', async function () {
        const {request} = await upload({});
        assert.equal(request.method, 'POST');
        const form = await parseForm(request);
        assert.deepEqual([...form.keys()], ['file']);
        const file = form.get('file') as File;
        assert.equal(file.name, 'payload.json');
        assert.equal(file.type, 'application/json');
        assert.equal(await file.text(), FILE_CONTENT);
      });

      it('should use the given method', async function () {
        const {request} = await upload({method: 'PUT'});
        assert.equal(request.method, 'PUT');
      });

      it('should put the file under the given fileFieldName', async function () {
        const {request} = await upload({fileFieldName: 'attachment'});
        const form = await parseForm(request);
        assert.deepEqual([...form.keys()], ['attachment']);
        assert.equal(await (form.get('attachment') as File).text(), FILE_CONTENT);
      });

      it('should send object formFields before the file part', async function () {
        const {request} = await upload({formFields: {key: 'uploads/a.json', policy: 'p1'}});
        const form = await parseForm(request);
        assert.deepEqual([...form.keys()], ['key', 'policy', 'file']);
        assert.equal(form.get('key'), 'uploads/a.json');
        assert.equal(form.get('policy'), 'p1');
      });

      it('should send array formFields in order, keeping repeated names', async function () {
        const {request} = await upload({
          formFields: [
            ['tag', 'a'],
            ['tag', 'b'],
          ],
        });
        const form = await parseForm(request);
        assert.deepEqual([...form.keys()], ['tag', 'tag', 'file']);
        assert.deepEqual(form.getAll('tag'), ['a', 'b']);
      });

      it('should send no form fields for formFields given as a JSON string', async function () {
        const {request} = await upload({formFields: '{"key":"uploads/a.json"}' as any});
        assert.deepEqual([...(await parseForm(request)).keys()], ['file']);
      });

      it('should drop a form field named like fileFieldName in any letter case', async function () {
        const {request} = await upload({fileFieldName: 'Upload', formFields: {uPLOAD: 'spoof', keep: 'yes'}});
        const form = await parseForm(request);
        assert.deepEqual([...form.keys()], ['keep', 'Upload']);
        assert.equal(await (form.get('Upload') as File).text(), FILE_CONTENT);
      });

      it('should send a number form field value as a string', async function () {
        const {request} = await upload({formFields: {field: 42}});
        assert.equal((await parseForm(request)).get('field'), '42');
      });

      it('should send a Blob form field value as a file part', async function () {
        const {request} = await upload({formFields: {extra: new Blob(['blob body'], {type: 'text/plain'})}});
        const extra = (await parseForm(request)).get('extra') as File;
        assert.equal(extra.type, 'text/plain');
        assert.equal(await extra.text(), 'blob body');
      });

      it('should send the given headers along with the multipart Content-Type', async function () {
        const {request} = await upload({headers: {'X-Trace-Id': 'trace-1'}});
        assert.equal(request.headers['x-trace-id'], 'trace-1');
        assert.match(String(request.headers['content-type']), /^multipart\/form-data; boundary=/);
      });

      it('should not send headers given as an array of name/value pairs', async function () {
        const {request} = await upload({headers: [['X-Trace-Id', 'trace-1']] as any});
        assert.equal(request.headers['x-trace-id'], undefined);
        assert.equal(await ((await parseForm(request)).get('file') as File).text(), FILE_CONTENT);
      });

      it('should replace a given Content-Type with the multipart one carrying the boundary', async function () {
        const {request} = await upload({headers: {'Content-Type': 'multipart/form-data'}});
        assert.match(String(request.headers['content-type']), /^multipart\/form-data; boundary=\S+/);
        assert.equal(await ((await parseForm(request)).get('file') as File).text(), FILE_CONTENT);
      });

      // As for the raw body below, the part type for a file without a MIME type is axios' own
      // default, so it is compared with what axios sends for a Blob without a type.
      it('should send a file with an unknown extension in a part without a MIME type of its own', async function () {
        const localPath = path.join(tmpDir, 'payload.appiumtest');
        await fs.writeFile(localPath, FILE_CONTENT);
        const {request} = await upload({}, {localPath});
        const server = await startServer();
        try {
          const form = new FormData();
          form.append('file', new Blob([FILE_CONTENT]), 'payload.appiumtest');
          await axios.post(server.url.href, form);
        } finally {
          await server.close();
        }
        const file = (await parseForm(request)).get('file') as File;
        const expected = (await parseForm(server.requests[0])).get('file') as File;
        assert.equal(file.name, 'payload.appiumtest');
        assert.equal(file.type, expected.type);
        assert.equal(await file.text(), FILE_CONTENT);
      });
    });

    describe('raw body', function () {
      it('should send the file bytes as the body with the given Content-Type when fileFieldName is empty', async function () {
        const {request} = await upload({
          method: 'PUT',
          fileFieldName: '',
          headers: {'Content-Type': 'video/mp4'},
        });
        assert.equal(request.method, 'PUT');
        assert.equal(request.headers['content-type'], 'video/mp4');
        assert.equal(request.body.toString(), FILE_CONTENT);
      });

      // The Content-Type axios picks for a stream body is axios' own default, so it is compared with
      // what axios sends for the same body when called directly instead of being pinned here.
      it('should add no Content-Type of its own when none is given', async function () {
        const {request} = await upload({method: 'PUT', fileFieldName: ''});
        const server = await startServer();
        try {
          await axios.put(server.url.href, createReadStream(jsonPath));
        } finally {
          await server.close();
        }
        assert.equal(request.headers['content-type'], server.requests[0].headers['content-type']);
        assert.equal(request.body.toString(), FILE_CONTENT);
      });

      it('should not send headers given as an array of name/value pairs', async function () {
        const {request} = await upload({fileFieldName: '', headers: [['X-Trace-Id', 'trace-1']] as any});
        assert.equal(request.headers['x-trace-id'], undefined);
        assert.equal(request.body.toString(), FILE_CONTENT);
      });

      it('should ignore formFields', async function () {
        const {request} = await upload({fileFieldName: '', formFields: {key: 'value'}});
        assert.equal(request.body.toString(), FILE_CONTENT);
      });
    });

    describe('auth', function () {
      it('should send Basic auth built from user/pass credentials', async function () {
        const {request} = await upload({auth: {user: 'alice', pass: 'secret'}});
        assert.equal(request.headers.authorization, `Basic ${Buffer.from('alice:secret').toString('base64')}`);
      });

      it('should send Basic auth on a raw-body upload', async function () {
        const {request} = await upload({method: 'PUT', fileFieldName: '', auth: {user: 'alice', pass: 'secret'}});
        assert.equal(request.headers.authorization, `Basic ${Buffer.from('alice:secret').toString('base64')}`);
        assert.equal(request.body.toString(), FILE_CONTENT);
      });

      it('should send no Authorization header for incomplete credentials', async function () {
        const {request} = await upload({auth: {user: 'alice'}});
        assert.equal(request.headers.authorization, undefined);
      });
    });

    describe('logging', function () {
      /** Parses the request options that are logged as JSON at the end of the debug message */
      function loggedOptions(log: ReturnType<typeof makeLog>): Record<string, unknown> {
        sinon.assert.calledOnce(log.debug);
        const message: string = log.debug.firstCall.args[0];
        return JSON.parse(message.slice(message.indexOf('{')));
      }

      it('should log the method and given timeout without the body', async function () {
        const {log} = await upload({method: 'PATCH', timeout: 12345});
        const options = loggedOptions(log);
        assert.equal(options.method, 'PATCH');
        assert.equal(options.timeout, 12345);
        assert.equal('data' in options, false);
      });

      it('should redact auth credentials in debug logs while still sending Basic auth', async function () {
        const {request, log} = await upload({auth: {user: 'alice', pass: 'secret-pass'}});
        const message: string = log.debug.firstCall.args[0];
        assert.equal(message.includes('secret-pass'), false, message);
        assert.equal(message.includes('alice'), false, message);
        assert.equal(loggedOptions(log).auth, '<redacted>');
        assert.equal(request.headers.authorization, `Basic ${Buffer.from('alice:secret-pass').toString('base64')}`);
      });

      it('should redact URL credentials in debug logs while preserving request auth', async function () {
        const {request, log, url} = await upload({}, {credentials: {username: 'alice', password: 'secret-pass'}});
        const message: string = log.debug.firstCall.args[0];
        assert.equal(message.includes('alice'), false, message);
        assert.equal(message.includes('secret-pass'), false, message);
        assert.equal(loggedOptions(log).url, url.href);
        assert.equal(request.headers.authorization, `Basic ${Buffer.from('alice:secret-pass').toString('base64')}`);
      });

      it('should redact sensitive headers case-insensitively without mutating caller headers', async function () {
        const headers = {
          Authorization: 'Bearer secret-token',
          'proxy-authorization': 'Basic proxy-secret',
          Cookie: 'sid=secret-cookie',
          'X-Api-Key': 'secret-api-key',
          'Private-Token': 'secret-private-token',
          'X-JFrog-Art-Api': 'secret-jfrog-key',
          'Api-Key': 'secret-generic-api-key',
          'X-Access-Token': 'secret-access-token',
          'X-Custom-Secret': 'secret-custom-value',
          'X-Service-Token': 'secret-service-token',
          'X-Trace-Id': 'trace-1',
        };
        const {request, log} = await upload({headers});
        const message: string = log.debug.firstCall.args[0];
        for (const secret of [
          'secret-token',
          'proxy-secret',
          'secret-cookie',
          'secret-api-key',
          'secret-private-token',
          'secret-jfrog-key',
          'secret-generic-api-key',
          'secret-access-token',
          'secret-custom-value',
          'secret-service-token',
        ]) {
          assert.equal(message.includes(secret), false, message);
        }
        assert.deepEqual(loggedOptions(log).headers, {
          Authorization: '<redacted>',
          'proxy-authorization': '<redacted>',
          Cookie: '<redacted>',
          'X-Api-Key': '<redacted>',
          'Private-Token': '<redacted>',
          'X-JFrog-Art-Api': '<redacted>',
          'Api-Key': '<redacted>',
          'X-Access-Token': '<redacted>',
          'X-Custom-Secret': '<redacted>',
          'X-Service-Token': '<redacted>',
          'X-Trace-Id': 'trace-1',
        });
        assert.equal(headers.Authorization, 'Bearer secret-token');
        assert.equal(request.headers.authorization, 'Bearer secret-token');
        assert.equal(request.headers['proxy-authorization'], 'Basic proxy-secret');
        assert.equal(request.headers.cookie, 'sid=secret-cookie');
        assert.equal(request.headers['x-api-key'], 'secret-api-key');
        assert.equal(request.headers['x-trace-id'], 'trace-1');
      });

      it('should log the default timeout when none is given', async function () {
        const {log} = await upload({});
        const options = loggedOptions(log);
        assert.equal(options.timeout, DEFAULT_TIMEOUT_MS);
      });

      it('should log the response status and text', async function () {
        const {log} = await upload({}, {status: 202});
        sinon.assert.calledOnce(log.info);
        const message: string = log.info.firstCall.args[0];
        assert.ok(message.includes('202'), message);
        assert.ok(message.includes('Accepted'), message);
      });
    });

    describe('errors', function () {
      it('should reject a failed request without logging a server response or leaking secrets', async function () {
        const server = await startServer(500);
        const log = makeLog();
        const url = new URL(server.url);
        url.username = 'alice';
        url.password = 'secret-pass';
        url.searchParams.set('X-Amz-Signature', 'sig-secret');
        const expectedBasic = Buffer.from('alice:secret-pass').toString('base64');
        try {
          await assert.rejects(
            uploadFileToHttp({
              localPath: jsonPath,
              url,
              options: {headers: {'Private-Token': 'priv-secret'}},
              log,
            }),
            (err) => {
              assert.ok(err instanceof AxiosError);
              assert.equal(err.response?.status, 500);
              const inspected = inspect(err, {depth: null});
              for (const secret of ['alice', 'secret-pass', expectedBasic, 'sig-secret', 'priv-secret']) {
                assert.equal(inspected.includes(secret), false, inspected);
              }
              return true;
            },
          );
        } finally {
          await server.close();
        }
        sinon.assert.notCalled(log.info);
      });

      it('should reject when the server does not answer within the given timeout', async function () {
        const server = await startServer(200, false);
        const log = makeLog();
        try {
          await assert.rejects(
            uploadFileToHttp({localPath: jsonPath, url: server.url, options: {timeout: 300}, log}),
            (err) => {
              assert.ok(err instanceof AxiosError);
              assert.equal(err.code, AxiosError.ECONNABORTED);
              return true;
            },
          );
        } finally {
          await server.close();
        }
      });

      it('should reject a Buffer form field with a TypeError naming it before sending anything', async function () {
        const server = await startServer();
        try {
          await assert.rejects(
            uploadFileToHttp({
              localPath: jsonPath,
              url: server.url,
              options: {formFields: {signature: Buffer.from('x')}},
              log: makeLog(),
            }),
            (err) => {
              assert.ok(err instanceof TypeError);
              assert.match(err.message, /formFields\.signature/);
              return true;
            },
          );
        } finally {
          await server.close();
        }
        assert.equal(server.requests.length, 0);
      });
    });
  });
});
