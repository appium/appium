import assert from 'node:assert/strict';
import {once} from 'node:events';
import {after, before, describe, it} from 'node:test';

import {DEFAULT_WS_PATHNAME_PREFIX, routeConfiguringFunction} from '@appium/base-driver';
import {getTestPort, TEST_HOST} from '@appium/driver-test-support';
import {WebSocket, WebSocketServer} from 'ws';

import {server} from '../../../lib/server.js';
import {FakeDriver} from '../protocol/fake-driver.js';

describe('Websockets (e2e)', function () {
  let baseServer: Awaited<ReturnType<typeof server>>;
  let driver: FakeDriver;
  let port: number;
  const SESSION_ID = 'foo';
  const WS_DATA = 'Hello';

  before(async function () {
    driver = new FakeDriver();
    driver.sessionId = SESSION_ID;
    port = await getTestPort();
    baseServer = await server({
      routeConfiguringFunction: routeConfiguringFunction(driver),
      port,
    });
  });

  after(async function () {
    await baseServer.close();
  });

  async function expectGreeting(client: WebSocket, signal: AbortSignal) {
    const [message] = await Promise.race([once(client, 'message', {signal}), once(client, 'close', {signal})]);
    assert.ok(Buffer.isBuffer(message), 'WebSocket closed before receiving data');
    assert.strictEqual(message.toString(), WS_DATA);
  }

  describe('web sockets support', function () {
    it('should survive percent-encoded upgrade paths and continue accepting connections', async function (t) {
      const wss = new WebSocketServer({noServer: true});
      wss.on('connection', (ws) => ws.send(WS_DATA));
      const endpoint = '/bidi/:sessionId';
      await baseServer.addWebSocketHandler(endpoint, wss);
      try {
        for (const sessionId of ['%FF', '%', 'valid-session']) {
          const client = new WebSocket(`ws://${TEST_HOST}:${port}/bidi/${sessionId}`);
          t.after(() => client.terminate());
          await expectGreeting(client, t.signal);
          const closed = once(client, 'close', {signal: t.signal});
          client.close();
          await closed;
        }
      } finally {
        await baseServer.removeWebSocketHandler(endpoint);
      }
    });

    it('should disconnect existing clients and reject new connections when a handler is removed', async function (t) {
      const wss = new WebSocketServer({noServer: true});
      wss.on('connection', (ws) => ws.send(WS_DATA));
      const endpoint = `${DEFAULT_WS_PATHNAME_PREFIX}/hello`;
      const url = `ws://${TEST_HOST}:${port}${endpoint}`;
      await baseServer.addWebSocketHandler(endpoint, wss);
      assert.strictEqual(Object.keys(await baseServer.getWebSocketHandlers()).length, 1);

      const client = new WebSocket(url);
      t.after(() => client.terminate());
      await expectGreeting(client, t.signal);
      const closed = once(client, 'close', {signal: t.signal});
      assert.strictEqual(await baseServer.removeWebSocketHandler(endpoint), true);
      await closed;
      assert.strictEqual(Object.keys(await baseServer.getWebSocketHandlers()).length, 0);

      const next = new WebSocket(url);
      t.after(() => next.terminate());
      await assert.rejects(once(next, 'open', {signal: t.signal}), {code: 'ECONNRESET'});
    });
  });
});
