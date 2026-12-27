import assert from 'node:assert/strict';
import {fork, type ChildProcess} from 'node:child_process';
import diagnosticsChannel from 'node:diagnostics_channel';
import {EventEmitter, once} from 'node:events';
import {after, before, describe, it} from 'node:test';
import {TLSSocket} from 'node:tls';
import {fileURLToPath} from 'node:url';

import {coerceScriptResult, pinServerCertificate} from '../../lib/execute-child.js';
import type {DriverScriptMessageEvent, ScriptResult} from '../../lib/types.js';

describe('coerceScriptResult', function () {
  it('should return null if the script result refers to itself', function () {
    const result: any = {};
    result.self = result;
    assert.strictEqual(coerceScriptResult(result), null);
  });
});

function connect(fingerprint: string | undefined, session?: Buffer): {destroyed: boolean; socket: TLSSocket} {
  const socket = new EventEmitter() as TLSSocket;
  Object.setPrototypeOf(socket, TLSSocket.prototype);
  const result = {destroyed: false, socket};
  socket.getPeerCertificate = (() =>
    fingerprint === undefined ? {} : {fingerprint256: fingerprint}) as TLSSocket['getPeerCertificate'];
  socket.getSession = (() => session) as TLSSocket['getSession'];
  socket.destroy = (() => {
    result.destroyed = true;
    return socket;
  }) as TLSSocket['destroy'];
  diagnosticsChannel.channel('undici:client:connected').publish({socket});
  return result;
}

describe('script logs', function () {
  let child: ChildProcess;

  before(function () {
    child = fork(fileURLToPath(new URL('../../lib/execute-child.js', import.meta.url)), [], {stdio: 'ignore'});
  });

  after(function () {
    child.kill();
  });

  async function run(script: string): Promise<ScriptResult> {
    assert.equal(child.exitCode, null, 'the child process has died');
    const event: DriverScriptMessageEvent = {
      // the scripts do not use the driver, so nothing connects to this address
      driverOpts: {
        sessionId: 'abc',
        options: {protocol: 'http', hostname: '127.0.0.1', port: 4723, path: '/'},
        isW3C: true,
        isMobile: true,
        capabilities: {platformName: 'Fake'},
      },
      script,
      timeoutMs: 5000,
    };
    const result = Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => assert.fail(`the child process ended with code ${code}`)),
    ]);
    child.send(event);
    return (await result)[0];
  }

  it('should keep values that can be converted to JSON', async function () {
    const {success} = await run(`console.log('text', 1, null, {a: [true]}); return 'done';`);
    assert.equal(success?.result, 'done');
    assert.deepEqual(success?.logs, {log: ['text', 1, null, {a: [true]}], warn: [], error: []});
  });

  it('should describe values that cannot be converted to JSON', async function () {
    const {success} = await run(`
      const obj = {name: 'foo'};
      obj.self = obj;
      console.log('text', obj);
      console.warn(10n);
      console.error([10n]);
      return 'done';
    `);
    assert.equal(success?.result, 'done');
    assert.deepEqual(success?.logs, {
      log: ['text', "<ref *1> { name: 'foo', self: [Circular *1] }"],
      warn: ['10n'],
      error: ['[ 10n ]'],
    });
  });

  it('should keep nested and long values if they are described', async function () {
    const {success} = await run(`
      console.log({a: {b: {c: {d: 'needed'}}}, id: 10n});
      console.warn([10n, ...Array(499).fill(7)]);
      console.error({id: 10n, text: 'x'.repeat(50000)});
      return 'done';
    `);
    const {log, warn, error} = success?.logs ?? {};
    assert.match(log?.[0], /d: 'needed'/);
    assert.equal(warn?.[0].match(/7/g).length, 499);
    assert.match(error?.[0], /x{50000}'/);
  });

  it('should not fail if a value cannot be described', async function () {
    const {success} = await run(`
      const fail = () => { throw new Error('no access'); };
      const prototype = new Proxy({}, {get: fail, getPrototypeOf: fail, getOwnPropertyDescriptor: fail});
      console.log(Object.create(prototype));
      return 'done';
    `);
    assert.equal(success?.result, 'done');
    assert.deepEqual(success?.logs.log, ['The script logged a value that cannot be described']);
  });
});

describe('pinServerCertificate', function () {
  it('should ignore a connection event that has no socket', function () {
    const pin = pinServerCertificate('AA:BB');
    try {
      const channel = diagnosticsChannel.channel('undici:client:connected');
      channel.publish(undefined);
      channel.publish({});
      assert.equal(pin.sawPinnedConnection(), false);
    } finally {
      pin();
    }
  });

  it('should destroy a resumed session that was not stored from a match', function () {
    const pin = pinServerCertificate('AA:BB');
    try {
      const matched = connect('AA:BB', Buffer.from('real-session'));
      assert.equal(pin.sawPinnedConnection(), true);
      assert.equal(matched.destroyed, false);
      const resumed = connect(undefined, Buffer.from('other-session'));
      assert.equal(resumed.destroyed, true);
    } finally {
      pin();
    }
  });

  it('should allow a resumed session stored from a matching certificate', function () {
    const session = Buffer.from('real-session');
    const pin = pinServerCertificate('AA:BB');
    try {
      connect('AA:BB', session);
      const resumed = connect(undefined, session);
      assert.equal(resumed.destroyed, false);
    } finally {
      pin();
    }
  });

  it('should allow a resumed session whose ticket arrived after the handshake', function () {
    const pin = pinServerCertificate('AA:BB');
    try {
      const matched = connect('AA:BB');
      const ticket = Buffer.from('later-ticket');
      matched.socket.emit('session', ticket);
      const resumed = connect(undefined, ticket);
      assert.equal(resumed.destroyed, false);
    } finally {
      pin();
    }
  });
});
