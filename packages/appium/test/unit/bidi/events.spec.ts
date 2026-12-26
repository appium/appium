import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {IncomingMessage} from 'node:http';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';
import {setImmediate} from 'node:timers/promises';

import {BaseDriver} from '@appium/base-driver';
import {BasePlugin} from '@appium/base-plugin';
import type {ExternalDriver} from '@appium/types';
import {WebSocket} from 'ws';

import {AppiumDriver} from '../../../lib/appium.js';

class EventSocket extends EventEmitter {
  readonly OPEN = WebSocket.OPEN;
  readonly readyState = WebSocket.OPEN;
  readonly messages: string[] = [];

  send(data: string | Buffer, _options: unknown, callback: () => void): void {
    this.messages.push(data.toString());
    callback();
  }
}

function connect(t: TestContext) {
  const appium = new AppiumDriver({} as ConstructorParameters<typeof AppiumDriver>[0]);
  const driver = new BaseDriver();
  const plugin = new BasePlugin('events');
  const socket = new EventSocket();
  appium.sessions.test = driver as ExternalDriver;
  appium.sessionPlugins.test = [plugin];
  appium.onBidiConnection(socket as unknown as WebSocket, {url: '/bidi/test'} as IncomingMessage);
  t.after(() => {
    socket.emit('close', 1000, Buffer.from(''));
  });
  return {appium, driver, plugin, socket};
}

describe('BiDi event delivery', function () {
  const cases: Array<{events: string[]; contexts?: string[]; context?: string; received: number}> = [
    {events: ['log.entryAdded'], context: 'a', received: 1},
    {events: ['log.entryAdded'], contexts: ['a'], context: 'a', received: 1},
    {events: ['log.entryAdded'], contexts: ['a'], context: 'b', received: 0},
    {events: ['log.entryAdded'], contexts: ['a'], received: 0},
    {events: ['log'], context: 'a', received: 1},
    {events: ['log'], received: 1},
    {events: ['log'], contexts: ['a'], context: 'a', received: 1},
    {events: ['log'], contexts: ['a'], context: 'b', received: 0},
    {events: ['logger'], context: 'a', received: 0},
    {events: ['log.entryAdded', 'log'], context: 'a', received: 1},
  ];

  for (const source of ['driver', 'plugin']) {
    for (const {events, contexts, context, received} of cases) {
      it(`delivers ${source} events for ${JSON.stringify({events, contexts, context})}`, async function (t) {
        const {driver, plugin, socket} = connect(t);
        await driver.bidiSubscribe(events, contexts);
        const emitter = source === 'driver' ? driver.eventEmitter : plugin.eventEmitter;
        const event = {method: 'log.entryAdded', context, params: {text: 'test'}};
        emitter.emit('bidiEvent', event);
        await setImmediate();
        assert.equal(socket.messages.length, received);
        if (received) {
          assert.equal(JSON.parse(socket.messages[0]).method, event.method);
        }

        await driver.bidiUnsubscribe(events, contexts ?? ['']);
        emitter.emit('bidiEvent', event);
        await setImmediate();
        assert.equal(socket.messages.length, received);
      });
    }
  }

  it('merges clock events from the driver and plugin only while subscribed', async function (t) {
    const {appium, driver, plugin, socket} = connect(t);
    const method = 'appium:clock.currentTime';

    const command = async (id: number, name: string) => {
      const data = Buffer.from(JSON.stringify({id, method: name, params: {events: [method]}}));
      const reply = await appium.onBidiMessage(data, appium.sessions.test, [plugin]);
      assert.equal(reply.type, 'success');
    };
    const tick = async (driverTime: number, pluginTime: number) => {
      driver.eventEmitter.emit('bidiEvent', {method, params: {time: driverTime}});
      plugin.eventEmitter.emit('bidiEvent', {method, params: {time: pluginTime}});
      await setImmediate();
      return socket.messages.splice(0).map((message) => JSON.parse(message));
    };

    assert.deepEqual(await tick(1, 2), []);
    await command(1, 'session.subscribe');
    assert.deepEqual(await tick(3, 4), [
      {type: 'event', method, context: '', params: {time: 3}},
      {type: 'event', method, context: '', params: {time: 4}},
    ]);
    await command(2, 'session.unsubscribe');
    assert.deepEqual(await tick(5, 6), []);
  });
});
