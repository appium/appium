import assert from 'node:assert/strict';
import diagnosticsChannel from 'node:diagnostics_channel';
import {EventEmitter} from 'node:events';
import {describe, it} from 'node:test';
import {TLSSocket} from 'node:tls';

import {coerceScriptResult, pinServerCertificate} from '../../lib/execute-child.js';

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
