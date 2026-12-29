import assert from 'node:assert/strict';
import {X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {text} from 'node:stream/consumers';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

import {getTestPort, TEST_HOST} from '@appium/driver-test-support';
import type {AppiumServer, ServerArgs} from '@appium/types';
import {sleep} from 'asyncbox';
import axios from 'axios';
import type {Application, Request, Response} from 'express';
import {createSandbox} from 'sinon';
import {exec} from 'teen_process';
import {WebSocketServer} from 'ws';

import {server} from '../../../lib/server.js';

async function generateCertificate(certPath: string, keyPath: string): Promise<void> {
  await exec('openssl', [
    'req',
    '-nodes',
    '-new',
    '-x509',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-subj',
    '/C=US/ST=State/L=City/O=company/OU=Com/CN=www.testserver.local',
  ]);
}

describe('server', function () {
  let hwServer: Awaited<ReturnType<typeof server>>;
  let port: number;
  let sandbox: sinon.SinonSandbox;
  let onPauseEntered: (() => void) | undefined;

  before(async function () {
    port = await getTestPort();

    function configureRoutes(app: Application) {
      app.get('/', (_req: Request, res: Response) => {
        res.header('content-type', 'text/html');
        res.status(200).send('Hello World!');
      });
      app.get('/python', (req: Request, res: Response) => {
        res.status(200).send(req.headers['content-type']);
      });
      app.get('/error', () => {
        throw new Error('hahaha');
      });
      app.get('/pause', async (_req: Request, res: Response) => {
        onPauseEntered?.();
        res.header('content-type', 'text/html');
        await sleep(1000);
        res.status(200).send('We have waited!');
      });
    }
    hwServer = await server({
      routeConfiguringFunction: configureRoutes,
      port,
    });
  });

  beforeEach(function () {
    sandbox = createSandbox();
    sandbox.stub(console, 'error');
  });

  after(async function () {
    await hwServer.close();
  });

  afterEach(function () {
    sandbox.restore();
  });

  it('should start up with our middleware', async function () {
    const {data} = await axios.get(`http://${TEST_HOST}:${port}/`);
    assert.strictEqual(data, 'Hello World!');
  });
  it('should keep the connection of a client open between its requests', async function () {
    const httpAgent = new http.Agent({keepAlive: true});
    try {
      await axios.get(`http://${TEST_HOST}:${port}/`, {httpAgent});
      const {request} = await axios.get(`http://${TEST_HOST}:${port}/`, {httpAgent});
      assert.strictEqual(request.reusedSocket, true);
    } finally {
      httpAgent.destroy();
    }
  });
  it('should catch errors in the catchall', async function () {
    await assert.rejects(axios.get(`http://${TEST_HOST}:${port}/error`));
  });
  it('should error if we try to start again on a port that is used', async function () {
    await assert.rejects(
      server({
        routeConfiguringFunction() {},
        port,
      }),
      /EADDRINUSE/,
    );
  });
  it('should not wait for the server close connections before finishing closing', async function () {
    // closing the server used to exit the process here, which ended the run of this file with no
    // failure and skipped the tests after this one
    const exit = sandbox.stub(process, 'exit');
    const pauseEntered = new Promise<void>((resolve) => {
      onPauseEntered = resolve;
    });
    const settled = axios.get(`http://${TEST_HOST}:${port}/pause`).then(
      (response) => ({response, error: undefined}),
      (error: unknown) => ({response: undefined, error}),
    );

    // close only once the server handles the request, and fail at once if the request ends first,
    // as it does with an error status for a wrong route
    const first = await Promise.race([
      pauseEntered.then(() => 'request in progress'),
      settled.then(() => 'request ended'),
    ]);
    assert.strictEqual(first, 'request in progress');

    const before = Date.now();
    await hwServer.close();
    // the route waits for 1000 ms, and closing must not wait for it
    assert.ok(Date.now() - before <= 800);

    // the server closed the connection without an HTTP response
    const {response, error} = await settled;
    assert.strictEqual(response, undefined);
    if (!axios.isAxiosError(error)) {
      assert.fail(`expected a transport error, got ${String(error)}`);
    }
    assert.strictEqual(error.response, undefined);
    assert.ok(error.code);
    assert.ok(exit.notCalled);
  });
  it('should error if we try to start on a bad hostname', {timeout: 60000}, async function () {
    await assert.rejects(
      server({
        routeConfiguringFunction: () => {},
        port,
        hostname: 'lolcathost',
      }),
      /ENOTFOUND|EADDRNOTAVAIL|EAI_AGAIN/,
    );
    await assert.rejects(
      server({
        routeConfiguringFunction: () => {},
        port,
        hostname: '1.1.1.1',
      }),
      /EADDRNOTAVAIL/,
    );
  });
});

describe('tls server', function () {
  let hwServer: AppiumServer;
  let port: number;
  const certPath = 'certificate.cert';
  const keyPath = 'certificate.key';
  const looseClient = axios.create({
    httpsAgent: new https.Agent({
      rejectUnauthorized: false,
    }),
  });
  let skip = false;

  before(async function () {
    try {
      await generateCertificate(certPath, keyPath);
    } catch (e) {
      if (process.env.CI) {
        throw e;
      }
      skip = true;
      return;
    }

    port = await getTestPort();

    function configureRoutes(app: Application) {
      app.get('/', (_req: Request, res: Response) => {
        res.header('content-type', 'text/html');
        res.status(200).send('Hello World!');
      });
    }

    hwServer = await server({
      routeConfiguringFunction: configureRoutes,
      cliArgs: {
        sslCertificatePath: certPath,
        sslKeyPath: keyPath,
      } as unknown as ServerArgs,
      port,
    });
  });

  after(async function () {
    await hwServer?.close();
  });

  it('should remember the fingerprint of the certificate it loaded', {skip}, async function () {
    assert.equal(hwServer.tlsCertificateFingerprint, new X509Certificate(await readFile(certPath)).fingerprint256);
  });

  it('should start up with our middleware', {skip}, async function () {
    const {data} = await looseClient.get(`https://${TEST_HOST}:${port}/`);
    assert.strictEqual(data, 'Hello World!');
  });
  it('should throw if untrusted', {skip}, async function () {
    await assert.rejects(axios.get(`https://${TEST_HOST}:${port}/`));
  });
  it('should throw if not secure', {skip}, async function () {
    await assert.rejects(axios.get(`http://${TEST_HOST}:${port}/`));
  });
});

type ServerWithPlugins = Awaited<ReturnType<typeof server>> & {
  _updated_plugin1?: boolean;
  _updated_plugin2?: boolean;
};

describe('server plugins', function () {
  let hwServer: ServerWithPlugins;
  let port: number;

  before(async function () {
    port = await getTestPort();
  });

  afterEach(async function () {
    try {
      await hwServer?.close();
    } catch {
      // ignore
    }
  });

  function updaterWithGetRoute(route: string, reply: string) {
    return async (app: Application, httpServer: ServerWithPlugins) => {
      app.get(`/${route}`, (_req: Request, res: Response) => {
        res.header('content-type', 'text/html');
        res.status(200).send(reply);
      });
      (httpServer as ServerWithPlugins & Record<string, boolean>)[`_updated_${route}`] = true;
    };
  }

  it('should allow one or more plugins to update the server', async function () {
    hwServer = (await server({
      routeConfiguringFunction: () => {},
      port,
      serverUpdaters: [
        updaterWithGetRoute('plugin1', 'res from plugin1 route'),
        updaterWithGetRoute('plugin2', 'res from plugin2 route'),
      ],
    })) as ServerWithPlugins;
    let {data} = await axios.get(`http://${TEST_HOST}:${port}/plugin1`);
    assert.strictEqual(data, 'res from plugin1 route');
    ({data} = await axios.get(`http://${TEST_HOST}:${port}/plugin2`));
    assert.strictEqual(data, 'res from plugin2 route');
    assert.strictEqual(hwServer._updated_plugin1, true);
    assert.strictEqual(hwServer._updated_plugin2, true);
  });
  it('should pass on errors from the plugin updateServer method', async function () {
    await assert.rejects(
      server({
        routeConfiguringFunction: () => {},
        port,
        serverUpdaters: [
          () => {
            throw new Error('ugh');
          },
        ],
      }),
      /ugh/,
    );
  });
});

describe('server close', function () {
  let sandbox: sinon.SinonSandbox;

  beforeEach(function () {
    sandbox = createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
  });

  it('should close an upgraded WebSocket connection instead of waiting for it', async function () {
    // closing the server used to exit the process when no shutdown timeout was given
    const exit = sandbox.stub(process, 'exit');
    const port = await getTestPort();
    const wsServer = await server({routeConfiguringFunction() {}, port});
    const wss = new WebSocketServer({noServer: true});
    try {
      await wsServer.addWebSocketHandler('/ws', wss);
      const client = new WebSocket(`ws://${TEST_HOST}:${port}/ws`);
      const clientClosed = new Promise<void>((resolve) => {
        client.addEventListener('close', () => resolve(), {once: true});
      });
      await new Promise<void>((resolve, reject) => {
        client.addEventListener('open', () => resolve(), {once: true});
        client.addEventListener('error', () => reject(new Error('WebSocket connection failed')), {once: true});
      });

      await wsServer.close();

      await clientClosed;
      assert.ok(exit.notCalled);
    } finally {
      wss.close();
      // a second close() resolves, so this also stops the server when the test failed before closing it
      await wsServer.close();
    }
  });

  it('should close each kept-alive connection after its last response, but not before', async function () {
    const exit = sandbox.stub(process, 'exit');
    const port = await getTestPort();
    const responses = [0, 1, 2].map(() => Promise.withResolvers<Response>());
    const closingServer = await server({
      routeConfiguringFunction: (app: Application) => {
        responses.forEach(({resolve}, i) => app.get(`/${i}`, (_req: Request, res: Response) => resolve(res)));
      },
      port,
      cliArgs: {shutdownTimeout: 3000} as unknown as ServerArgs,
    });
    const clients = [net.connect(port, TEST_HOST), net.connect(port, TEST_HOST)];
    try {
      const received = Promise.all(clients.map((client) => text(client)));
      const get = (path: string) => `GET ${path} HTTP/1.1\r\nHost: ${TEST_HOST}\r\n\r\n`;
      clients[0].write(get('/0') + get('/1'));
      clients[1].write(get('/2'));
      const [first, second, other] = await Promise.all(responses.map(({promise}) => promise));
      const closed = closingServer.close();
      // keeps the response in the write buffer of the socket, end() would call uncork()
      other.socket!.cork();
      const uncork = sandbox.stub(other.socket!, 'uncork');
      other.send('other');
      for (const res of [first, second]) {
        const responseClosed = once(res, 'close');
        res.send('pipelined');
        await responseClosed;
      }
      uncork.restore();
      other.socket!.uncork();
      const [pipelined, single] = await received;
      assert.match(pipelined, /pipelined[^]+pipelined/);
      assert.match(single, /other/);
      await closed;
      assert.ok(exit.notCalled);
    } finally {
      clients.forEach((client) => client.destroy());
      await closingServer.close();
    }
  });
});
