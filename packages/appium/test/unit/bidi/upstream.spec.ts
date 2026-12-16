import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';

import {BaseDriver} from '@appium/base-driver';
import type {ExternalDriver} from '@appium/types';
import sinon from 'sinon';
import {type RawData, WebSocket, WebSocketServer} from 'ws';

import {BidiUpstreamChannel, BidiUpstreamError, channelKeyOf} from '../../../lib/bidi/upstream.js';

const SESSION_ID = 'upstream-session';
const MAX_ID = Number.MAX_SAFE_INTEGER;

interface Frame {
  text: string;
  isBinary: boolean;
}

// no idle timer, which would keep the test process alive for a minute after the tests
function newDriver(): BaseDriver<any> {
  const driver = new BaseDriver<any>();
  driver.newCommandTimeoutMs = 0;
  return driver;
}

describe('channelKeyOf', function () {
  const keyOf = (bidiProxyChannelKey?: unknown) => channelKeyOf({bidiProxyChannelKey});

  it('should return the declared key', function () {
    assert.equal(keyOf('x:channel'), 'x:channel');
  });

  it('should ignore a missing, empty or non-string key', function () {
    assert.equal(channelKeyOf({}), undefined);
    for (const value of [undefined, null, '', 1, {}]) {
      assert.equal(keyOf(value), undefined);
    }
  });

  it('should reject the fields of the protocol itself', function () {
    for (const value of ['id', 'type', 'method', 'params', 'result', 'error', 'message', 'context']) {
      assert.equal(keyOf(value), undefined);
    }
  });
});

describe('BidiUpstreamChannel', function () {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async function () {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  async function setup(driver: BaseDriver<any> = newDriver(), holdSend?: Promise<void>, channelKey?: string) {
    driver.sessionId = SESSION_ID;
    const server = new WebSocketServer({port: 0, host: '127.0.0.1'});
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const serverSockets: WebSocket[] = [];
    const serverFrames: Frame[] = [];
    const waiters: (() => void)[] = [];
    const connection = new Promise<WebSocket>((resolve) => {
      server.once('connection', (socket) => {
        serverSockets.push(socket);
        socket.on('message', (data: RawData, isBinary: boolean) => {
          serverFrames.push({text: data.toString(), isBinary});
          waiters.splice(0).forEach((notify) => notify());
        });
        resolve(socket);
      });
    });
    const upstream = new WebSocket(`ws://127.0.0.1:${(server.address() as {port: number}).port}`);
    const socket = await connection;
    await new Promise<void>((resolve) =>
      upstream.readyState === WebSocket.OPEN ? resolve() : upstream.once('open', resolve),
    );
    const clientFrames: Frame[] = [];
    const channel = new BidiUpstreamChannel(
      upstream,
      async (data) => {
        upstream.send(data);
        await holdSend;
      },
      async (data, options) => {
        clientFrames.push({text: data.toString(), isBinary: Boolean(options?.binary)});
      },
      driver as unknown as ExternalDriver,
      channelKey,
    );
    cleanups.push(async () => {
      upstream.terminate();
      socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return {
      channel,
      driver,
      upstream,
      socket,
      serverFrames,
      clientFrames,
      // resolves once the server has received at least n frames
      async received(n: number) {
        while (serverFrames.length < n) {
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      },
      async flush() {
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    };
  }

  it('should forward client frames and upstream frames unchanged', async function () {
    const {channel, socket, serverFrames, clientFrames, received, flush} = await setup();
    const frame = '{"id":  7,"method":"browsingContext.getTree","params":{}}';
    const answer = '{"type":"success","id":7,"result":{"contexts":[]}}';
    const forwarded = channel.forward(Buffer.from(frame));
    await received(1);
    socket.send(answer);
    socket.send(Buffer.from([0, 1, 2]), {binary: true});
    socket.send('not json');
    socket.send('{"type":"event","method":"script.message","params":{}}');
    await forwarded;
    await flush();

    assert.deepEqual(serverFrames, [{text: frame, isBinary: false}]);
    assert.deepEqual(
      clientFrames.map((f) => f.text),
      [answer, '\u0000\u0001\u0002', 'not json', '{"type":"event","method":"script.message","params":{}}'],
    );
    assert.deepEqual(
      clientFrames.map((f) => f.isBinary),
      [false, true, false, false],
    );
  });

  describe('forward', function () {
    it('should report the result of a client command before its response reaches the client', async function () {
      const {channel, socket, clientFrames, received} = await setup();
      const seen: unknown[] = [];
      const forwarded = channel.forward(
        Buffer.from(JSON.stringify({id: 3, method: 'session.subscribe', params: {events: ['a.b']}})),
        (result) => seen.push([result, clientFrames.length]),
      );
      await received(1);
      socket.send(JSON.stringify({type: 'success', id: 3, result: {subscription: 'x'}}));
      await forwarded;

      assert.deepEqual(seen, [[{subscription: 'x'}, 0]]);
    });

    it('should match out-of-order responses when a client reuses an observed command ID', async function () {
      const {channel, socket, serverFrames, clientFrames, received} = await setup();
      const seen: string[] = [];
      const frame = (event: string) =>
        Buffer.from(JSON.stringify({id: 7, method: 'session.subscribe', params: {events: [event]}}));
      const first = channel.forward(frame('a.one'), () => seen.push('one'));
      await received(1);
      const second = channel.forward(frame('a.two'), () => seen.push('two'));
      await received(2);
      const [one, two] = serverFrames.map(({text}) => JSON.parse(text).id);
      socket.send(JSON.stringify({id: two, type: 'success', result: {}, 'goog:channel': 'b'}));
      socket.send(JSON.stringify({id: one, type: 'error', error: 'invalid argument', message: 'unknown event'}));
      await Promise.all([first, second]);

      assert.deepEqual(seen, ['two']);
      assert.deepEqual(
        clientFrames.map(({text}) => JSON.parse(text)),
        [
          {id: 7, type: 'success', result: {}, 'goog:channel': 'b'},
          {id: 7, type: 'error', error: 'invalid argument', message: 'unknown event'},
        ],
      );
    });

    it('should not report an error response', async function () {
      const {channel, socket, received} = await setup();
      const seen: unknown[] = [];
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: 3, method: 'a.b', params: {}})), (r) =>
        seen.push(r),
      );
      await received(1);
      socket.send(JSON.stringify({type: 'error', id: 3, error: 'invalid argument', message: 'no'}));
      await forwarded;

      assert.deepEqual(seen, []);
    });
  });

  describe('channels', function () {
    it('should send the channel in the field that the driver declares', async function () {
      const {channel, socket, serverFrames, received} = await setup(undefined, undefined, 'x:channel');
      const result = channel.execute('session.subscribe', {events: ['log.entryAdded']}, undefined, 'a');
      await received(1);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {}}));
      await result;

      assert.equal(JSON.parse(serverFrames[0].text)['x:channel'], 'a');
    });

    it('should ignore channels if the driver declares no field', async function () {
      const {channel, socket, serverFrames, received} = await setup();
      const result = channel.execute('session.subscribe', {events: ['log.entryAdded']}, undefined, 'a');
      await received(1);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {}}));
      await result;

      assert.deepEqual(Object.keys(JSON.parse(serverFrames[0].text)).sort(), ['id', 'method', 'params']);
      assert.equal(channel.channelOf({'x:channel': 'a'}), undefined);
      assert.deepEqual(channel.tag({id: 1}, 'a'), {id: 1});
    });

    it('should read and set the channel of a frame', async function () {
      const {channel} = await setup(undefined, undefined, 'x:channel');

      assert.equal(channel.channelOf({'x:channel': 'a'}), 'a');
      assert.equal(channel.channelOf({'x:channel': 1}), undefined);
      assert.equal(channel.channelOf(null), undefined);
      assert.deepEqual(channel.tag({id: 1}, 'a'), {id: 1, 'x:channel': 'a'});
      assert.deepEqual(channel.tag({id: 1}, undefined), {id: 1});
    });
  });

  describe('execute', function () {
    it('should resolve with the result and not forward the response to the client', async function () {
      const {channel, socket, serverFrames, clientFrames, received, flush} = await setup();
      const result = channel.execute('session.subscribe', {events: ['log.entryAdded']});
      await received(1);
      assert.deepEqual(JSON.parse(serverFrames[0].text), {
        id: MAX_ID,
        method: 'session.subscribe',
        params: {events: ['log.entryAdded']},
      });
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {subscription: 'abc'}}));

      assert.deepEqual(await result, {subscription: 'abc'});
      await flush();
      assert.deepEqual(clientFrames, []);
    });

    it('should reject with the upstream error and not forward the response to the client', async function () {
      const {channel, socket, clientFrames, received, flush} = await setup();
      const result = channel.execute('session.subscribe', {events: ['nope']});
      await received(1);
      socket.send(
        JSON.stringify({
          type: 'error',
          id: MAX_ID,
          error: 'invalid argument',
          message: 'no such event',
          stacktrace: 'st',
        }),
      );

      await assert.rejects(result, (err: unknown) => {
        assert.ok(err instanceof BidiUpstreamError);
        assert.equal(err.code, 'invalid argument');
        assert.equal(err.message, 'no such event');
        assert.equal(err.upstreamStacktrace, 'st');
        return true;
      });
      await flush();
      assert.deepEqual(clientFrames, []);
    });

    it('should call onResponse before the next upstream frame is forwarded', async function () {
      const {channel, socket, clientFrames, received} = await setup();
      const order: string[] = [];
      const event = '{"type":"event","method":"log.entryAdded","params":{}}';
      const result = channel.execute('session.subscribe', {events: ['log.entryAdded']}, () => {
        order.push(`onResponse (client frames: ${clientFrames.length})`);
      });
      await received(1);
      // both frames are likely to arrive in one chunk
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {subscription: 'abc'}}));
      socket.send(event);
      await result;
      while (!clientFrames.length) {
        await new Promise((resolve) => setImmediate(resolve));
      }

      assert.deepEqual(order, ['onResponse (client frames: 0)']);
      assert.equal(clientFrames[0].text, event);
    });

    it('should count ids down and skip the ids of the client commands in flight', async function () {
      const {channel, socket, serverFrames, received} = await setup();
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: MAX_ID, method: 'a.b', params: {}})));
      await received(1);
      const first = channel.execute('session.unsubscribe', {subscriptions: ['x']});
      await received(2);

      assert.equal(JSON.parse(serverFrames[1].text).id, MAX_ID - 1);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID - 1, result: {}}));
      await first;
      const second = channel.execute('session.unsubscribe', {subscriptions: ['y']});
      await received(3);
      assert.equal(JSON.parse(serverFrames[2].text).id, MAX_ID - 2);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID - 2, result: {}}));
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {}}));
      await Promise.all([second, forwarded]);
    });

    it('should hold a client command whose id is in flight as an internal one until it is answered', async function () {
      const {channel, socket, serverFrames, clientFrames, received, flush} = await setup();
      const internal = channel.execute('session.subscribe', {events: ['log.entryAdded']});
      await received(1);
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: MAX_ID, method: 'a.b', params: {}})));
      await flush();
      assert.equal(serverFrames.length, 1);

      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {subscription: 'abc'}}));
      await internal;
      await received(2);
      assert.equal(JSON.parse(serverFrames[1].text).method, 'a.b');
      const clientAnswer = JSON.stringify({type: 'success', id: MAX_ID, result: {}});
      socket.send(clientAnswer);
      await forwarded;
      assert.deepEqual(
        clientFrames.map((f) => f.text),
        [clientAnswer],
      );
    });
  });

  describe('execute edge cases', function () {
    it('should not leave a rejection unhandled if the socket closes while sending', async function () {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      cleanups.push(() => void process.off('unhandledRejection', onUnhandled));
      // keeps the send pending until the socket has been closed
      const holdSend = Promise.withResolvers<void>();
      const {channel, upstream, socket, received} = await setup(newDriver(), holdSend.promise);
      const rejected = assert.rejects(
        channel.execute('session.subscribe', {events: ['log.entryAdded']}),
        /has been closed/,
      );
      await received(1);
      const upstreamClosed = new Promise((resolve) => upstream.once('close', resolve));
      socket.close();
      await upstreamClosed;
      await new Promise((resolve) => setImmediate(resolve));
      holdSend.resolve();
      await rejected;
      // unhandled rejections are reported after the microtasks of the current turn
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      assert.deepEqual(unhandled, []);
    });

    it('should settle the command and go on if onResponse throws', async function () {
      const {channel, socket, clientFrames, received, flush} = await setup();
      const result = channel.execute('session.subscribe', {events: ['log.entryAdded']}, () => {
        throw new Error('callback failed');
      });
      await received(1);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {subscription: 'abc'}}));
      socket.send('{"type":"event","method":"log.entryAdded","params":{}}');

      assert.deepEqual(await result, {subscription: 'abc'});
      await flush();
      assert.equal(clientFrames.length, 1);
      // a client command with the same id is not held back by the settled one
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: MAX_ID, method: 'a.b', params: {}})));
      await received(2);
      socket.send(JSON.stringify({type: 'success', id: MAX_ID, result: {}}));
      await forwarded;
    });
  });

  describe('close', function () {
    it('should reject the internal commands and release the client commands', async function () {
      const {channel, socket, received} = await setup();
      const internal = channel.execute('session.subscribe', {events: ['log.entryAdded']});
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: 1, method: 'a.b', params: {}})));
      await received(2);
      const rejected = assert.rejects(internal, /has been closed/);
      socket.close();

      await rejected;
      await forwarded;
    });

    it('should release the client commands when the client has gone', async function () {
      const {channel, received} = await setup();
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: 1, method: 'a.b', params: {}})));
      await received(1);
      channel.releaseClientCommands();

      await forwarded;
    });
  });

  describe('idle timeout', function () {
    it('should keep the idle timer suspended until a forwarded command is answered', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      const driver = new BaseDriver<any>();
      driver.sessionId = SESSION_ID;
      driver.newCommandTimeoutMs = 1000;
      await driver.startNewCommandTimeout();
      cleanups.push(() => {
        clock.restore();
        return driver.clearNewCommandTimeout();
      });
      const {channel, socket, received} = await setup(driver);
      const forwarded = channel.forward(Buffer.from(JSON.stringify({id: 1, method: 'a.b', params: {}})));
      await received(1);

      await clock.tickAsync(2000);
      assert.equal(driver.sessionId, SESSION_ID);
      socket.send(JSON.stringify({type: 'success', id: 1, result: {}}));
      await forwarded;
      await clock.tickAsync(999);
      assert.equal(driver.sessionId, SESSION_ID);
      await clock.tickAsync(1);
      assert.equal(driver.sessionId, null);
      clock.restore();
    });
  });
});
