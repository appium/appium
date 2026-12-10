import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

import {fs, tempDir} from '@appium/support';
import type {ExternalDriver} from '@appium/types';

import {ExecuteDriverPlugin} from '../../lib/plugin.js';

const CERT = `-----BEGIN CERTIFICATE-----
MIIBgDCCASegAwIBAgIUBzO+r/nHe7+DN4b3rZUOm3KSWHwwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLYXBwaXVtLXVuaXQwHhcNMjYxMjA5MTM0MzI2WhcNMjYxMjEw
MTM0MzI2WjAWMRQwEgYDVQQDDAthcHBpdW0tdW5pdDBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABBSgjH0TRJzsrOWgcwVk4V3L4EQawasO8t+/AyqqPYdT1slEk085
KeTFf/O8pw8GAKTQyz7hewWJedTIWBVkJ7OjUzBRMB0GA1UdDgQWBBSEMZXtJ8gi
GLJ7Y6Bc69LdtYbDsDAfBgNVHSMEGDAWgBSEMZXtJ8giGLJ7Y6Bc69LdtYbDsDAP
BgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIB1AQCAA1Y9i/ds+wzLU
SH/b2blrz1e8aNUE5tgdcq0dAiA9ETiJAkIeB1NohDDdYm0Pl1BxU1Wyuack9j8t
oNe/tg==
-----END CERTIFICATE-----
`;
const CERT_FINGERPRINT =
  'E0:FB:53:9C:EE:21:04:95:7C:6D:90:8E:A8:CE:6B:34:41:D3:01:91:8F:93:16:55:3A:4F:7B:F2:29:B2:05:75';
let certPath: string | undefined;

function fakeDriver(
  serverHost = '127.0.0.1',
  secure?: boolean,
  boundAddress?: string,
  extra: Partial<Pick<ExternalDriver, 'caps' | 'opts'>> = {},
) {
  const address = () => (boundAddress ? {address: boundAddress, family: 'IPv6', port: 4723} : null);
  return {
    isFeatureEnabled: () => true,
    serverHost,
    serverPort: 4723,
    serverPath: '/',
    sessionId: 'fake-session-id',
    caps: {},
    opts: {sslCertificatePath: certPath},
    ...(secure === undefined ? {} : {server: {isSecure: () => secure, address}}),
    ...extra,
  } as unknown as ExternalDriver;
}

/**
 * A child process which ends the given way instead of ever returning a result
 */
function dyingProcess(code: number | null, signal: string | null) {
  const scriptProc = new EventEmitter() as any;
  scriptProc.connected = false;
  scriptProc.exitCode = code;
  scriptProc.kill = () => {};
  // a real child process cannot exit in the same tick as the message we send to it
  scriptProc.send = () => setImmediate(() => scriptProc.emit('exit', code, signal));
  return scriptProc;
}

async function runScript(
  scriptProc: any,
  timeoutMs: number,
  serverHost?: string,
  secure?: boolean,
  boundAddress?: string,
  extra?: Partial<Pick<ExternalDriver, 'caps' | 'opts'>>,
) {
  const originalFork = cp.fork;
  (cp as any).fork = (_modulePath: string, args?: unknown, options?: unknown) => {
    scriptProc.forkOptions = args != null && !Array.isArray(args) ? args : options;
    return scriptProc;
  };
  try {
    const plugin = new ExecuteDriverPlugin('execute-driver');
    return await plugin.executeDriverScript(
      async () => {},
      fakeDriver(serverHost, secure, boundAddress, extra),
      'return 1',
      'webdriverio',
      timeoutMs,
    );
  } finally {
    (cp as any).fork = originalFork;
  }
}

// no_proxy is deleted first, as Windows treats both names as one variable
async function withNoProxy(value: string, fn: () => Promise<void>) {
  const previousNoProxy = process.env.NO_PROXY;
  const previousLowerNoProxy = process.env.no_proxy;
  delete process.env.no_proxy;
  process.env.NO_PROXY = value;
  try {
    await fn();
  } finally {
    if (previousNoProxy === undefined) {
      delete process.env.NO_PROXY;
    } else {
      process.env.NO_PROXY = previousNoProxy;
    }
    if (previousLowerNoProxy === undefined) {
      delete process.env.no_proxy;
    } else {
      process.env.no_proxy = previousLowerNoProxy;
    }
  }
}

function childThatReturnsOptions() {
  const scriptProc = new EventEmitter() as any;
  scriptProc.connected = false;
  scriptProc.exitCode = null;
  scriptProc.kill = () => {};
  let sentPayload: any;
  scriptProc.send = (payload: any) => {
    sentPayload = payload;
    setImmediate(() => scriptProc.emit('message', {success: true}));
  };
  return {
    scriptProc,
    options: () => sentPayload.driverOpts.options,
    payload: () => sentPayload,
  };
}

describe('execute driver plugin', function () {
  let certDir: string | undefined;

  before(async function () {
    certDir = await tempDir.openDir();
    certPath = path.join(certDir, 'server.cert');
    await fs.writeFile(certPath, CERT);
  });

  after(async function () {
    if (certDir) {
      await fs.rimraf(certDir);
    }
  });

  it('should exist', function () {
    assert.ok(ExecuteDriverPlugin);
  });

  it('should reject if the child process ends with an error code', async function () {
    await assert.rejects(runScript(dyingProcess(1, null), 60000), /ended without returning a result/);
  });

  it('should reject if the child process is killed by a signal', async function () {
    await assert.rejects(runScript(dyingProcess(null, 'SIGKILL'), 60000), /ended without returning a result/);
  });

  it('should resolve with an undefined result if the child exits cleanly without a message', async function () {
    assert.equal(await runScript(dyingProcess(0, null), 60000), undefined);
  });

  it('should pass a usable hostname to webdriverio if the server listens on an IPv6 address', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::1');

    assert.equal(child.options().hostname, '[::1]');
    assert.equal(child.options().protocol, 'http');
    assert.equal(child.options().strictSSL, undefined);
  });

  it('should use https when the server listener is TLS', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '127.0.0.1', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    assert.equal(child.options().hostname, '127.0.0.1');
  });

  it('should skip TLS checks when the TLS server listens on all interfaces', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '0.0.0.0', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
  });

  it('should keep TLS checks when the TLS server listens on a network address', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '192.168.1.5', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, undefined);
    assert.equal(child.scriptProc.forkOptions, undefined);
  });

  it('should skip TLS checks for any IPv4 loopback address and bypass the proxy', async function () {
    await withNoProxy('example.com', async () => {
      const child = childThatReturnsOptions();

      await runScript(child.scriptProc, 60000, '127.0.0.2', true);

      assert.equal(child.options().protocol, 'https');
      assert.equal(child.options().strictSSL, false);
      const noProxy = child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/);
      assert.ok(noProxy.includes('example.com'));
      assert.ok(noProxy.includes('127.0.0.2'));
    });
  });

  it('should skip TLS checks for an IPv6 loopback listener and bypass the proxy', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::1', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    const bypass = new URL('https://[::1]/').hostname;
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes(bypass));
  });

  it('should skip TLS checks when the TLS server listens on localhost', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, 'localhost', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes('localhost'));
  });

  it('should connect to the address a localhost TLS server is bound to', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, 'localhost', true, '::1');

    assert.equal(child.options().hostname, '[::1]');
    assert.equal(child.options().strictSSL, false);
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes('[::1]'));
  });

  it('should bypass the proxy when NO_PROXY already contains localhost in another case', async function () {
    await withNoProxy('LOCALHOST', async () => {
      const child = childThatReturnsOptions();

      await runScript(child.scriptProc, 60000, 'localhost', true);

      assert.equal(child.options().protocol, 'https');
      assert.equal(child.options().strictSSL, false);
      assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes('localhost'));
    });
  });

  it('should skip TLS checks when the TLS server listens on all IPv6 interfaces', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    const bypass = new URL('https://[::]/').hostname;
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes(bypass));
  });

  it('should skip TLS checks for an IPv4-mapped loopback address', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::ffff:127.0.0.1', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    const bypass = new URL('https://[::ffff:127.0.0.1]/').hostname;
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes(bypass));
  });

  it('should skip TLS checks for an IPv4-mapped loopback address written in hex', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::ffff:7f00:2', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, false);
    const bypass = new URL('https://[::ffff:7f00:2]/').hostname;
    assert.ok(child.scriptProc.forkOptions.env.NO_PROXY.split(/[\s,;]+/).includes(bypass));
  });

  it('should keep TLS checks for an IPv4-mapped network address', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '::ffff:c0a8:105', true);

    assert.equal(child.options().protocol, 'https');
    assert.equal(child.options().strictSSL, undefined);
    assert.equal(child.scriptProc.forkOptions, undefined);
  });

  it('should use http when the server listener is not TLS', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '127.0.0.1', false);

    assert.equal(child.options().protocol, 'http');
    assert.equal(child.options().strictSSL, undefined);
    assert.equal(child.payload().certFingerprint, undefined);
  });

  it('should pin the server certificate when TLS checks are skipped', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '0.0.0.0', true);

    assert.equal(child.payload().certFingerprint, CERT_FINGERPRINT);
  });

  it('should not pin the server certificate when TLS checks are kept', async function () {
    const child = childThatReturnsOptions();

    await runScript(child.scriptProc, 60000, '192.168.1.5', true);

    assert.equal(child.payload().certFingerprint, undefined);
  });

  it('should fail if the certificate of a TLS server cannot be pinned', async function () {
    await assert.rejects(
      runScript(childThatReturnsOptions().scriptProc, 60000, '127.0.0.1', true, undefined, {opts: {} as any}),
      /path of its certificate is unknown/,
    );
  });

  it('should not pass the BiDi URL to the child when TLS checks are skipped', async function () {
    const child = childThatReturnsOptions();
    const caps = {platformName: 'Fake', webSocketUrl: 'wss://127.0.0.1:4723/bidi/fake-session-id'} as any;

    await runScript(child.scriptProc, 60000, '127.0.0.1', true, undefined, {caps});

    assert.deepEqual(child.payload().driverOpts.capabilities, {platformName: 'Fake'});
    assert.equal(caps.webSocketUrl, 'wss://127.0.0.1:4723/bidi/fake-session-id');
  });

  it('should keep the BiDi URL when TLS checks are kept', async function () {
    const child = childThatReturnsOptions();
    const caps = {webSocketUrl: 'wss://192.168.1.5:4723/bidi/fake-session-id'} as any;

    await runScript(child.scriptProc, 60000, '192.168.1.5', true, undefined, {caps});

    assert.equal(child.payload().driverOpts.capabilities.webSocketUrl, caps.webSocketUrl);
  });
});
