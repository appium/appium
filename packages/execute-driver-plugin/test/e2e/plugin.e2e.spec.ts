import assert from 'node:assert/strict';
import {X509Certificate} from 'node:crypto';
import https from 'node:https';
import net, {type AddressInfo} from 'node:net';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {pluginE2EHarness} from '@appium/plugin-test-support';
import {fs, node, tempDir} from '@appium/support';
import {exec} from 'teen_process';
import {attach, remote as wdio} from 'webdriverio';
import type {Browser} from 'webdriverio';

import {pinServerCertificate, W3C_ELEMENT_KEY} from '../../lib/execute-child.js';

const THIS_PLUGIN_DIR = node.getModuleRootSync('@appium/execute-driver-plugin', fileURLToPath(import.meta.url))!;
const APPIUM_HOME = path.join(THIS_PLUGIN_DIR, 'local_appium_home');
const FAKE_DRIVER_DIR = path.join(THIS_PLUGIN_DIR, '..', 'fake-driver');
const TEST_HOST = '127.0.0.1';
const TEST_FAKE_APP = path.join(APPIUM_HOME, 'node_modules', '@appium', 'fake-driver', 'test', 'fixtures', 'app.xml');

const TEST_CAPS = {
  platformName: 'Fake',
  'appium:automationName': 'Fake',
  'appium:deviceName': 'Fake',
  'appium:app': TEST_FAKE_APP,
};
type WebdriverIOConfig = Parameters<typeof wdio>[0];
const WDIO_OPTS: WebdriverIOConfig = {
  hostname: TEST_HOST,
  connectionRetryCount: 0,
  capabilities: TEST_CAPS,
};

describe('ExecuteDriverPlugin', function () {
  let driver: Browser;

  const basicScript = `return 'foo'`;
  const e2eSetupOpts = {
    host: TEST_HOST,
    driverName: 'fake',
    driverSource: 'local' as const,
    driverSpec: FAKE_DRIVER_DIR,
    pluginName: 'execute-driver',
    pluginSource: 'local' as const,
    pluginSpec: THIS_PLUGIN_DIR,
    appiumHome: APPIUM_HOME,
  };

  after(async function () {
    await fs.rimraf(APPIUM_HOME);
  });

  describe('without --allow-insecure set', function () {
    let port: number;
    const {setup, teardown} = pluginE2EHarness({...e2eSetupOpts});

    before(async function () {
      // workaround for https://github.com/nodejs/node/issues/64061
      await exec(process.execPath, ['--version']);

      const {server} = await setup();
      const address = server.address();
      port = (address as AddressInfo).port;
      driver = await wdio({...WDIO_OPTS, port});
    });
    after(async function () {
      try {
        await driver?.deleteSession();
      } finally {
        await teardown();
      }
    });

    it('should not work unless the allowInsecure feature flag is set', async function () {
      await assert.rejects(driver.executeDriverScript(basicScript), /allow-insecure.+execute_driver_script/i);
    });
  });

  describe('with --allow-insecure set', function () {
    let port: number;
    const {setup, teardown} = pluginE2EHarness({
      ...e2eSetupOpts,
      serverArgs: {allowInsecure: ['*:execute_driver_script']},
    });
    before(async function () {
      const {server} = await setup();
      const address = server.address();
      port = (address as AddressInfo).port;
      driver = await wdio({...WDIO_OPTS, port});
    });
    after(async function () {
      try {
        await driver?.deleteSession();
      } finally {
        await teardown();
      }
    });

    it('should execute a webdriverio script in the context of session', async function () {
      const script = `
        const timeouts = await driver.getTimeouts();
        const status = await driver.status();
        return [timeouts, status];
      `;
      const expectedTimeouts = {script: 30000, pageLoad: 300000, implicit: 0, command: 60000};
      const {result, logs} = await driver.executeDriverScript(script);
      assert.deepStrictEqual((result as any)[0], expectedTimeouts);
      assert.ok((result as any)[1].build);
      assert.ok((result as any)[1].build.version);
      assert.deepStrictEqual(logs, {error: [], warn: [], log: []});
    });

    it('should fail with any script type other than webdriverio currently', async function () {
      const script = `return 'foo'`;
      await assert.rejects(driver.executeDriverScript(script, 'wd'), /webdriverio/);
    });

    it('should execute a webdriverio script that returns elements correctly', async function () {
      const script = `
        return await driver.$("#Button1");
      `;
      const {result} = await driver.executeDriverScript(script);
      assert.deepStrictEqual(result, {
        [W3C_ELEMENT_KEY]: '1',
      });
    });

    it('should execute a webdriverio script that returns elements in deep structure', async function () {
      const script = `
        const el = await driver.$("#Button1");
        return {element: el, elements: [el, el]};
      `;
      const {result} = await driver.executeDriverScript(script);
      const elObj = {
        [W3C_ELEMENT_KEY]: '1',
      };
      assert.deepStrictEqual(result, {element: elObj, elements: [elObj, elObj]});
    });

    it('should store and return logs to the user', async function () {
      const script = `
        console.log("foo");
        console.log("foo2");
        console.warn("bar");
        console.error("baz");
        return null;
      `;
      const {logs} = await driver.executeDriverScript(script);
      assert.deepStrictEqual(logs, {log: ['foo', 'foo2'], warn: ['bar'], error: ['baz']});
    });

    it('should have appium specific commands available', async function () {
      const script = `
        return typeof driver.lock;
      `;
      const {result} = await driver.executeDriverScript(script);
      assert.strictEqual(result, 'function');
    });

    it('should correctly handle errors that happen in a webdriverio script', async function () {
      const script = `
        return await driver.$("~notfound");
      `;
      const {result} = await driver.executeDriverScript(script);
      // wdio 10 sets a real Error here, which JSON-serializes to an empty object
      assert.ok((result as any).error);
      assert.strictEqual((result as any).selector, '~notfound');
      assert.strictEqual((result as any).sessionId, driver.sessionId);
    });

    it('should correctly handle errors that happen when a script cannot be compiled', async function () {
      const script = `
        return {;
      `;
      await assert.rejects(driver.executeDriverScript(script), /Could not execute driver script.+Unexpected token/);
    });

    it('should execute a script that ends with a line comment', async function () {
      const {result} = await driver.executeDriverScript(`return 'foo'; // done`);
      assert.strictEqual(result, 'foo');
    });

    for (const [script, message] of [
      [`throw new Error('no such item')`, 'Error: no such item'],
      [`throw 'no such item'`, 'Error: no such item'],
      [`throw {code: 42}`, 'Error: { code: 42 }'],
      [`throw null`, 'Error: null'],
      [`throw {message: 'no such item', stack: 1n}`, 'Error: no such item'],
      [`return Promise.reject()`, 'Error: undefined'],
      [`throw {get message() { throw 1; }}`, 'Error: The script threw a value that cannot be described'],
      [`throw new Proxy({}, {get() { throw 1; }})`, 'Error: The script threw a value that cannot be described'],
    ]) {
      it(`should report what was thrown by the script: ${script}`, async function () {
        await assert.rejects(driver.executeDriverScript(script), (err: Error) => {
          assert.ok(err.message.includes(`Original error was: ${message}`), err.message);
          return true;
        });
      });
    }

    for (const script of [
      `throw 'x'.repeat(5_000_000)`,
      `throw new Error('x'.repeat(5_000_000))`,
      `throw Object.fromEntries(Array.from({length: 100_000}, (_, i) => ['x' + i, i]))`,
    ]) {
      it(`should shorten a very long error: ${script}`, async function () {
        await assert.rejects(driver.executeDriverScript(script), (err: Error) => {
          // don't print the message here, it is several MB long if this fails
          assert.ok(/Original error was: Error: (x|\{\s+x0: 0)/.test(err.message));
          assert.ok(err.message.length < 10_000, `The message has ${err.message.length} characters`);
          return true;
        });
      });
    }

    it('should be able to use standard promise and timeout functions in a driver script', async function () {
      const script = `
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return true;
      `;
      await assert.rejects(driver.executeDriverScript(script, 'webdriverio', 50), /.+50.+timeout.+/);
    });
  });

  describe('over TLS with a self-signed certificate', function () {
    const PROXY_ENV_NAMES = [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'no_proxy',
      'NODE_USE_ENV_PROXY',
      'NODE_OPTIONS',
    ] as const;
    let certDir: string;
    let port: number;
    let proxy: net.Server;
    let proxyConnections = 0;
    const savedEnv: Partial<Record<(typeof PROXY_ENV_NAMES)[number], string>> = {};
    // filled in before the server starts, as the certificate is generated then
    const serverArgs: Record<string, unknown> = {allowInsecure: ['*:execute_driver_script']};
    const {setup, teardown} = pluginE2EHarness({...e2eSetupOpts, serverArgs});

    before(async function () {
      for (const name of PROXY_ENV_NAMES) {
        savedEnv[name] = process.env[name];
      }
      certDir = await tempDir.openDir();
      serverArgs.sslCertificatePath = path.join(certDir, 'server.cert');
      serverArgs.sslKeyPath = path.join(certDir, 'server.key');
      await exec('openssl', [
        'req',
        '-nodes',
        '-new',
        '-x509',
        '-keyout',
        serverArgs.sslKeyPath as string,
        '-out',
        serverArgs.sslCertificatePath as string,
        '-subj',
        '/CN=appium-e2e',
      ]);
      const {server} = await setup();
      ({port} = server.address() as AddressInfo);
      driver = await wdio({...WDIO_OPTS, port, protocol: 'https', strictSSL: false});

      proxy = net.createServer((socket) => {
        proxyConnections++;
        socket.destroy();
      });
      await new Promise<void>((resolve) => proxy.listen(0, TEST_HOST, resolve));
      const proxyUrl = `http://${TEST_HOST}:${(proxy.address() as AddressInfo).port}`;
      // webdriver and Node read these when a process starts, so only the script child picks them up.
      // A lowercase name on the runner would bypass the proxy this test is watching.
      delete process.env.http_proxy;
      delete process.env.https_proxy;
      delete process.env.no_proxy;
      process.env.HTTP_PROXY = proxyUrl;
      process.env.HTTPS_PROXY = proxyUrl;
      delete process.env.NO_PROXY;
    });
    after(async function () {
      for (const name of PROXY_ENV_NAMES) {
        if (savedEnv[name] === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = savedEnv[name];
        }
      }
      proxy?.close();
      try {
        await driver?.deleteSession();
      } finally {
        await teardown();
        if (certDir) {
          await fs.rimraf(certDir);
        }
      }
    });

    async function executeDriverWithoutProxy() {
      const seen = proxyConnections;
      const {result} = await driver.executeDriverScript(`return (await driver.status()).build.version;`);
      assert.equal(typeof result, 'string');
      assert.equal(proxyConnections, seen);
    }

    function setChildEnvProxyMode(mode: 'NODE_USE_ENV_PROXY' | 'quoted' | 'underscore') {
      delete process.env.NODE_USE_ENV_PROXY;
      delete process.env.NODE_OPTIONS;
      if (mode === 'NODE_USE_ENV_PROXY') {
        process.env.NODE_USE_ENV_PROXY = '1';
      } else if (mode === 'quoted') {
        process.env.NODE_OPTIONS = '"--use-env-proxy"';
      } else {
        process.env.NODE_OPTIONS = '--use_env_proxy';
      }
    }

    it('should execute a webdriverio script against the TLS server without going through a proxy', async function () {
      setChildEnvProxyMode('NODE_USE_ENV_PROXY');
      await executeDriverWithoutProxy();
    });

    it('should not go through a proxy when NODE_OPTIONS quotes the env proxy flag', async function () {
      setChildEnvProxyMode('quoted');
      await executeDriverWithoutProxy();
    });

    it('should not go through a proxy when NODE_OPTIONS uses the underscore env proxy flag', async function () {
      setChildEnvProxyMode('underscore');
      await executeDriverWithoutProxy();
    });

    it('should keep working when the session capability names another certificate path', async function () {
      const session = await wdio({
        ...WDIO_OPTS,
        port,
        protocol: 'https',
        strictSSL: false,
        capabilities: {
          ...TEST_CAPS,
          'appium:sslCertificatePath': '/tmp/attacker.pem',
        } as WebdriverIOConfig['capabilities'],
      });
      try {
        const {result} = await session.executeDriverScript(`return (await driver.status()).build.version;`);
        assert.equal(typeof result, 'string');
      } finally {
        await session.deleteSession();
      }
    });

    it('should keep pinning the loaded certificate after the certificate file is replaced', async function () {
      const certPath = serverArgs.sslCertificatePath as string;
      const originalCert = await fs.readFile(certPath);
      try {
        await exec('openssl', [
          'req',
          '-nodes',
          '-new',
          '-x509',
          '-keyout',
          path.join(certDir, 'replaced.key'),
          '-out',
          certPath,
          '-subj',
          '/CN=appium-e2e',
        ]);
        const {result} = await driver.executeDriverScript(`return (await driver.status()).build.version;`);
        assert.equal(typeof result, 'string');
      } finally {
        await fs.writeFile(certPath, originalCert);
      }
    });

    it('should not send any request to a local server with another certificate', async function () {
      const otherKeyPath = path.join(certDir, 'other.key');
      const otherCertPath = path.join(certDir, 'other.cert');
      await exec('openssl', [
        'req',
        '-nodes',
        '-new',
        '-x509',
        '-keyout',
        otherKeyPath,
        '-out',
        otherCertPath,
        '-subj',
        '/CN=appium-e2e',
      ]);
      let requests = 0;
      const impostor = https.createServer(
        {cert: await fs.readFile(otherCertPath), key: await fs.readFile(otherKeyPath)},
        (_req, res) => {
          requests++;
          res.end(JSON.stringify({value: {}}));
        },
      );
      await new Promise<void>((resolve) => impostor.listen(0, TEST_HOST, resolve));
      const appiumCert = new X509Certificate(await fs.readFile(serverArgs.sslCertificatePath as string));
      const unpin = pinServerCertificate(appiumCert.fingerprint256);
      try {
        await assert.rejects(
          attach({
            sessionId: 'fake-session-id',
            options: {
              protocol: 'https',
              hostname: TEST_HOST,
              port: (impostor.address() as AddressInfo).port,
              strictSSL: false,
              connectionRetryCount: 0,
            },
            capabilities: {},
          }),
        );
        assert.equal(requests, 0);
      } finally {
        unpin();
        impostor.close();
      }
    });

    it('should not resume a TLS 1.2 session from another certificate after the real server was checked', async function () {
      const otherKeyPath = path.join(certDir, 'resume.key');
      const otherCertPath = path.join(certDir, 'resume.cert');
      await exec('openssl', [
        'req',
        '-nodes',
        '-new',
        '-x509',
        '-keyout',
        otherKeyPath,
        '-out',
        otherCertPath,
        '-subj',
        '/CN=appium-e2e',
      ]);
      let requests = 0;
      // TLS 1.2 sends the session ticket before the handshake ends, so undici caches it
      // even though the pin then closes that connection.
      const impostor = https.createServer(
        {cert: await fs.readFile(otherCertPath), key: await fs.readFile(otherKeyPath), maxVersion: 'TLSv1.2'},
        (_req, res) => {
          requests++;
          res.end(JSON.stringify({value: {}}));
        },
      );
      // The first connection reaches Appium, every later one reaches the impostor on the same port
      let firstConnection: net.Socket | undefined;
      let upstream: net.Socket | undefined;
      const front = net.createServer((socket) => {
        if (firstConnection) {
          impostor.emit('connection', socket);
          return;
        }
        firstConnection = socket;
        upstream = net.connect(port, TEST_HOST);
        socket.pipe(upstream).pipe(socket);
      });
      await new Promise<void>((resolve) => front.listen(0, TEST_HOST, resolve));
      const appiumCert = new X509Certificate(await fs.readFile(serverArgs.sslCertificatePath as string));
      const pin = pinServerCertificate(appiumCert.fingerprint256);
      try {
        const checked = await attach({
          sessionId: driver.sessionId,
          options: {
            protocol: 'https',
            hostname: TEST_HOST,
            port: (front.address() as AddressInfo).port,
            strictSSL: false,
            connectionRetryCount: 0,
          },
          capabilities: {},
        });
        assert.equal(pin.sawPinnedConnection(), true);
        // the next request has to open a new connection
        const closed = new Promise((resolve) => firstConnection!.once('close', resolve));
        upstream!.destroy();
        firstConnection!.destroy();
        await closed;
        // The first attempt meets the impostor certificate, the second one offers its cached session
        for (let attempt = 0; attempt < 2; attempt++) {
          await assert.rejects(checked.status());
        }
        assert.equal(requests, 0);
      } finally {
        pin();
        front.close();
        impostor.close();
      }
    });
  });
});
