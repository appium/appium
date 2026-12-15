import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {describe, it} from 'node:test';

import type {ExtensionCore} from '@appium/base-driver';
import sinon from 'sinon';
import {WebSocket} from 'ws';

import {eventCountsOf, startEventDelivery} from '../../../lib/bidi/event-delivery.js';
import type {BiDiConnectionGuard} from '../../../lib/bidi/flow-control.js';
import type {ForwardedSubscriptions} from '../../../lib/bidi/forwarded-subscriptions.js';
import {BIDI_EVENT_NAME} from '../../../lib/constants.js';

type Source = Pick<ExtensionCore, 'bidiEventSubs' | 'eventEmitter' | 'log'>;

function newSource(bidiEventSubs: Record<string, string[]> = {}): Source {
  return {
    bidiEventSubs,
    eventEmitter: new EventEmitter(),
    log: {debug: sinon.spy(), warn: sinon.spy()},
  } as unknown as Source;
}

function setup(options: {driver?: Source; plugins?: ExtensionCore[]; subscriptions?: unknown} = {}) {
  const onDispose = sinon.spy();
  const ws = Object.assign(new EventEmitter(), {readyState: WebSocket.OPEN as number});
  const sent: any[] = [];
  const guard = {
    checkBuffer: () => true,
    isCongested: () => false,
    dispose: sinon.spy(),
  };
  const driver = options.driver ?? newSource({'appium:x': ['']});
  const dispose = startEventDelivery({
    ws: ws as unknown as WebSocket,
    driver,
    plugins: options.plugins ?? [],
    send: async (data) => {
      sent.push(JSON.parse(data.toString()));
    },
    guard: guard as unknown as BiDiConnectionGuard,
    subscriptions: (options.subscriptions ?? null) as ForwardedSubscriptions | null,
    onDispose,
  });
  const emit = async (source: Source, event: object) => {
    source.eventEmitter.emit(BIDI_EVENT_NAME, event);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return {ws, sent, guard, driver, dispose, emit, onDispose};
}

describe('event delivery', function () {
  it('should send a subscribed event with the empty context by default', async function () {
    const {sent, driver, emit} = setup();
    await emit(driver, {method: 'appium:x.y', params: {a: 1}});

    assert.deepEqual(sent, [{type: 'event', context: '', method: 'appium:x.y', params: {a: 1}}]);
  });

  it('should match the subscriptions by the event, the module and the context', async function () {
    const driver = newSource({'appium:x': ['ctx'], 'appium:z.y': ['']});
    const {sent, emit} = setup({driver});
    await emit(driver, {method: 'appium:x.y', context: 'other', params: {}});
    await emit(driver, {method: 'appium:x.y', context: 'ctx', params: {}});
    await emit(driver, {method: 'appium:z.y', params: {}});
    await emit(driver, {method: 'appium:z.other', params: {}});

    assert.deepEqual(
      sent.map((e) => e.method),
      ['appium:x.y', 'appium:z.y'],
    );
  });

  it('should deliver the events of the plugins and skip a plugin without an event emitter', async function () {
    const plugin = newSource({}) as unknown as ExtensionCore;
    const noEmitter = {} as ExtensionCore;
    const driver = newSource({'appium:p': ['']});
    const {sent, emit} = setup({driver, plugins: [plugin, noEmitter]});
    await emit(plugin as unknown as Source, {method: 'appium:p.q', params: {}});

    assert.deepEqual(
      sent.map((e) => e.method),
      ['appium:p.q'],
    );
  });

  it('should warn about a malformed event and not send it', async function () {
    const {sent, driver, emit} = setup();
    await emit(driver, {params: {}});

    assert.deepEqual(sent, []);
    assert.equal((driver.log.warn as sinon.SinonSpy).callCount, 1);
  });

  it('should log only the first event of a method and count them', async function () {
    const {driver, emit} = setup();
    for (let i = 0; i < 3; i++) {
      await emit(driver, {method: 'appium:x.y', params: {}});
    }

    assert.equal((driver.log.debug as sinon.SinonSpy).callCount, 1);
    assert.equal(eventCountsOf(driver)['appium:x.y'], 3);
  });

  it('should write the event once per channel of a forwarded connection', async function () {
    const subscriptions = {
      channelsOf: sinon.stub().returns(['a', undefined]),
      hasSubscription: sinon.stub().returns(true),
      tag: (frame: object, channel: string) => ({...frame, channel}),
    };
    const {sent, driver, emit} = setup({subscriptions});
    await emit(driver, {method: 'appium:x.y', params: {}});

    assert.deepEqual(
      sent.map((e) => e.channel),
      ['a', undefined],
    );
  });

  it('should send nothing if a forwarded connection has not subscribed itself', async function () {
    const subscriptions = {channelsOf: () => [], hasSubscription: () => true, tag: (f: object) => f};
    const {sent, driver, emit} = setup({subscriptions});
    await emit(driver, {method: 'appium:x.y', params: {}});

    assert.deepEqual(sent, []);
  });

  it('should stop and release the guard when disposed', async function () {
    const {sent, guard, driver, dispose, emit} = setup();
    dispose();
    await emit(driver, {method: 'appium:x.y', params: {}});

    assert.deepEqual(sent, []);
    assert.equal(driver.eventEmitter.listenerCount(BIDI_EVENT_NAME), 0);
    assert.equal(guard.dispose.callCount, 1);
  });

  it('should release everything only once, however often it is stopped', function () {
    const {ws, guard, dispose, onDispose} = setup();
    dispose();
    dispose();
    ws.emit('close');

    assert.equal(guard.dispose.callCount, 1);
    assert.equal(onDispose.callCount, 1);
  });

  it('should dispose when the socket is gone and when it closes', async function () {
    const closing = setup();
    closing.ws.readyState = WebSocket.CLOSING;
    await closing.emit(closing.driver, {method: 'appium:x.y', params: {}});

    assert.deepEqual(closing.sent, []);
    assert.equal(closing.driver.eventEmitter.listenerCount(BIDI_EVENT_NAME), 0);

    const closed = setup();
    closed.ws.emit('close');
    assert.equal(closed.driver.eventEmitter.listenerCount(BIDI_EVENT_NAME), 0);
  });
});
