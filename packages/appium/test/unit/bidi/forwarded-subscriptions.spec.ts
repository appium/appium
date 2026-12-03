import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import {afterEach, describe, it} from 'node:test';

import {BaseDriver} from '@appium/base-driver';
import {BasePlugin} from '@appium/base-plugin';
import sinon from 'sinon';
import {type RawData, WebSocket, WebSocketServer} from 'ws';

import type {AppiumDriver} from '../../../lib/appium.js';
import {cleanupBidiSockets, onBidiConnection, onBidiMessage} from '../../../lib/bidi/commands.js';

const SESSION_ID = 'forwarded-session';
// the limit of the subscriptions of a driver
const MAX_SUBSCRIPTIONS = 100;
const CLOCK = 'appium:clock.currentTime';
const PLUGIN_EVENT = 'appium:fake.pluginThingRetrieved';
const NETWORK = 'network.beforeRequestSent';
const UPSTREAM_EVENTS = new Set([NETWORK, 'log.entryAdded', 'goog:cdp.Network.requestWillBeSent']);
const UPSTREAM_MODULES = new Set(['network', 'log', 'goog:cdp']);

type Message = Record<string, any>;

class ForwardedDriver extends BaseDriver<any> {
  /** Delay the local `session.subscribe` until resolved */
  holdLocalSubscribe: Promise<void> | null = null;
  /** The number of the local `session.subscribe` calls so far */
  localSubscribeCalls = 0;
  /** Delay only the calls from this number on */
  holdFromCall = 0;
  /** Reject the local `session.subscribe` */
  failLocalSubscribe = false;

  constructor(private readonly url: string) {
    super();
  }
  override async bidiSubscribe(...args: Parameters<BaseDriver<any>['bidiSubscribe']>) {
    if (++this.localSubscribeCalls >= this.holdFromCall) {
      await this.holdLocalSubscribe;
    }
    if (this.failLocalSubscribe) {
      throw new Error('no slot');
    }
    return await super.bidiSubscribe(...args);
  }
  override get bidiProxyUrl(): string {
    return this.url;
  }
  static newBidiEvents = {'appium:clock': {currentTime: {}}, log: {entryAdded: {}}};
}

class EventPlugin extends BasePlugin {
  static newBidiEvents = {'appium:fake': {pluginThingRetrieved: {}}};
}

/** Mimics the BiDi server of Chromedriver: unknown events and subscription ids are rejected */
class FakeUpstream {
  readonly frames: string[] = [];
  readonly subscriptions = new Map<string, string[]>();
  /** Delay the answers to `session.subscribe` until released */
  holdSubscribe: Promise<void> | null = null;
  /** Frames sent right after the success response of `session.subscribe` */
  afterSubscribe: Message[] = [];
  /** Answer `session.unsubscribe` with a transient error and keep the subscriptions */
  failUnsubscribe = false;
  private counter = 0;
  private sockets = new Set<WebSocket>();

  private constructor(readonly server: WebSocketServer) {
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('message', (data: RawData) => void this.onFrame(socket, data));
    });
  }

  /** Start the server on a free port */
  static async create(): Promise<FakeUpstream> {
    const server = new WebSocketServer({port: 0, host: '127.0.0.1'});
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return new FakeUpstream(server);
  }

  /** The WebSocket URL of the server */
  get url(): string {
    return `ws://127.0.0.1:${(this.server.address() as {port: number}).port}`;
  }

  /** The methods of the frames received so far */
  get methods(): string[] {
    return this.frames.map((f) => JSON.parse(f).method);
  }

  /** Send an event to the connections, like the real server does only if the event is subscribed */
  emit(method: string, params: object = {}): void {
    const names = [method, method.split('.')[0]];
    if (![...this.subscriptions.values()].some((events) => events.some((e) => names.includes(e)))) {
      return;
    }
    for (const socket of this.sockets) {
      socket.send(JSON.stringify({type: 'event', method, params}));
    }
  }

  /** Drop the connections and stop the server */
  async close(): Promise<void> {
    this.sockets.forEach((socket) => socket.terminate());
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async onFrame(socket: WebSocket, data: RawData): Promise<void> {
    const text = data.toString();
    this.frames.push(text);
    let command: Message;
    try {
      command = JSON.parse(text);
    } catch {
      return;
    }
    const {id, method, params} = command;
    const error = (message: string) =>
      socket.send(JSON.stringify({type: 'error', id, error: 'invalid argument', message}));
    if (method === 'session.subscribe') {
      await this.holdSubscribe;
      const events = params?.events;
      if (!Array.isArray(events)) {
        return error('events must be an array');
      }
      const unknown = events.find((e: string) => !UPSTREAM_EVENTS.has(e) && !UPSTREAM_MODULES.has(e));
      if (unknown) {
        return error(`unknown event ${unknown}`);
      }
      const subscription = `upstream-${++this.counter}`;
      this.subscriptions.set(subscription, events);
      socket.send(JSON.stringify({type: 'success', id, result: {subscription}}));
      this.afterSubscribe.forEach((frame) => socket.send(JSON.stringify(frame)));
    } else if (method === 'session.unsubscribe' && this.failUnsubscribe) {
      socket.send(JSON.stringify({type: 'error', id, error: 'unknown error', message: 'try later'}));
    } else if (method === 'session.unsubscribe' && params?.subscriptions) {
      const unknown = params.subscriptions.find((s: string) => !this.subscriptions.has(s));
      if (unknown) {
        return error(`no such subscription ${unknown}`);
      }
      params.subscriptions.forEach((s: string) => this.subscriptions.delete(s));
      socket.send(JSON.stringify({type: 'success', id, result: {}}));
    } else {
      socket.send(JSON.stringify({type: 'success', id, result: {echo: method}}));
    }
  }
}

class Client {
  readonly messages: Message[] = [];
  private nextId = 1;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data: RawData) => this.messages.push(JSON.parse(data.toString())));
  }

  /** Open a BiDi connection of the session to Appium */
  static async connect(port: number): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/bidi/${SESSION_ID}`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return new Client(ws);
  }

  /** The events received so far */
  get events(): Message[] {
    return this.messages.filter((m) => m.type === 'event');
  }

  /** Send a command and wait for the response with its id */
  async request(method: string, params: object = {}): Promise<Message> {
    const id = this.nextId++;
    this.sendRaw(JSON.stringify({id, method, params}));
    return await until(() => this.messages.find((m) => m.id === id));
  }

  /** Send a command with the given `goog:channel` and wait for the response with its id */
  async requestOnChannel(method: string, params: object, channel: string): Promise<Message> {
    const id = this.nextId++;
    this.sendRaw(JSON.stringify({id, method, params, 'goog:channel': channel}));
    return await until(() => this.messages.find((m) => m.id === id));
  }

  /** Send a frame as it is */
  sendRaw(data: string): void {
    this.ws.send(data);
  }

  /** Send `session.subscribe` and wait for the response */
  async subscribe(events: string[], extra: object = {}): Promise<Message> {
    return await this.request('session.subscribe', {events, ...extra});
  }
}

async function until<T>(probe: () => T | undefined | false, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  for (let attempt = 0; ; attempt++) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for the condition');
    }
    // the first polls are quick, so that long sequences of requests stay fast
    await new Promise((resolve) => (attempt < 50 ? setImmediate(resolve) : setTimeout(resolve, 5)));
  }
}

const settle = async () => await new Promise((resolve) => setTimeout(resolve, 50));

describe('forwarded connections', function () {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async function () {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  async function setup() {
    const upstream = await FakeUpstream.create();
    const driver = new ForwardedDriver(upstream.url);
    driver.sessionId = SESSION_ID;
    // no idle timer, which would keep the test process alive for a minute after the tests
    driver.newCommandTimeoutMs = 0;
    const plugin = new EventPlugin('event-plugin');
    const onBidiMessageSpy = sinon.spy(onBidiMessage);
    const silent = {debug() {}, info() {}, warn() {}, error() {}};
    const appium = {
      log: silent,
      args: {},
      sessions: {[SESSION_ID]: driver},
      bidiSockets: {} as Record<string, WebSocket[]>,
      bidiProxyClients: {} as Record<string, WebSocket>,
      pluginsForSession: () => [plugin],
      onBidiMessage: onBidiMessageSpy,
    };
    const appiumServer = new WebSocketServer({port: 0, host: '127.0.0.1'});
    await new Promise<void>((resolve) => appiumServer.once('listening', resolve));
    appiumServer.on('connection', (ws, req) =>
      onBidiConnection.call(appium as unknown as AppiumDriver, ws, req as IncomingMessage),
    );
    const clients: Client[] = [];
    cleanups.push(async () => {
      clients.forEach((client) => client.ws.terminate());
      await driver.clearNewCommandTimeout();
      await upstream.close();
      await new Promise<void>((resolve) => appiumServer.close(() => resolve()));
    });
    const port = (appiumServer.address() as {port: number}).port;
    return {
      upstream,
      driver,
      plugin,
      appium,
      onBidiMessageSpy,
      async connect(): Promise<Client> {
        const client = await Client.connect(port);
        clients.push(client);
        return client;
      },
      emitClock: () => driver.eventEmitter.emit('bidiEvent', {method: CLOCK, params: {time: 1}}),
    };
  }

  const subscriptionIdOf = (response: Message): string => response.result.subscription;

  describe('subscribe', function () {
    it('should forward a subscription to upstream events untouched', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const frame = `{"id": 5,  "method":"session.subscribe","params":{"events":["${NETWORK}"]}}`;
      client.sendRaw(frame);
      const response = await until(() => client.messages.find((m) => m.id === 5));

      assert.equal(response.type, 'success');
      assert.deepEqual(upstream.frames, [frame]);
      assert.match(subscriptionIdOf(response), /^upstream-/);
    });

    it('should recognize a method name written with JSON escapes', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      client.sendRaw(`{"id":1,"method":"session\\u002esubscribe","params":{"events":["${CLOCK}"]}}`);
      const response = await until(() => client.messages.find((m) => m.id === 1));

      assert.equal(response.type, 'success');
      assert.deepEqual(upstream.frames, []);
      emitClock();
      assert.equal((await until(() => client.events[0])).method, CLOCK);
    });

    it('should forward the commands that cannot be handled as they are', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const frames = [
        '{"id":1,"method":"session.subscribe","params":{"events":"nope"}}',
        '{"id":"x","method":"session.subscribe","params":{"events":["appium:clock.currentTime"]}}',
        '{"id":3,"method":"session.subscribe","params":{"events":[1]}}',
        '{"id":4,"method":"session.subscribe","params":{"events":[]}}',
        'not json but mentions session.subscribe',
      ];
      frames.forEach((frame) => client.sendRaw(frame));
      await until(() => upstream.frames.length === frames.length);

      assert.deepEqual(upstream.frames, frames);
    });

    it('should handle a subscription to the events of Appium locally', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      const response = await client.subscribe([CLOCK]);

      assert.equal(response.type, 'success');
      assert.deepEqual(upstream.frames, []);
      emitClock();
      assert.equal((await until(() => client.events[0])).method, CLOCK);
    });

    it('should split the events between the local and the upstream handling', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      const response = await client.subscribe([CLOCK, NETWORK]);

      assert.equal(response.type, 'success');
      assert.deepEqual(
        upstream.frames.map((f) => JSON.parse(f).params),
        [{events: [NETWORK]}],
      );
      emitClock();
      upstream.emit(NETWORK);
      await until(() => client.events.length === 2);
      assert.deepEqual(
        client.events.map((e) => e.method).sort((a, b) => a.localeCompare(b)),
        [CLOCK, NETWORK].sort((a, b) => a.localeCompare(b)),
      );
    });

    for (const name of ['log.entryAdded', 'log']) {
      it(`should handle ${name} on both sides`, async function () {
        const {upstream, driver, connect} = await setup();
        const client = await connect();
        const response = await client.subscribe([name]);

        assert.equal(response.type, 'success');
        assert.deepEqual(
          upstream.frames.map((f) => JSON.parse(f).params),
          [{events: [name]}],
        );
        assert.deepEqual(Object.keys(driver.bidiEventSubs), [name]);
        // the id of the local part is returned
        assert.ok(!subscriptionIdOf(response).startsWith('upstream-'));
        driver.eventEmitter.emit('bidiEvent', {method: 'log.entryAdded', params: {type: 'syslog'}, context: ''});
        upstream.emit('log.entryAdded', {type: 'console'});
        await until(() => client.events.length === 2);
        assert.deepEqual(
          client.events.map((e) => e.params.type).sort((a, b) => a.localeCompare(b)),
          ['console', 'syslog'],
        );
      });
    }

    it('should deliver the events of plugins', async function () {
      const {plugin, connect} = await setup();
      const client = await connect();
      await client.subscribe([PLUGIN_EVENT]);
      plugin.eventEmitter.emit('bidiEvent', {method: PLUGIN_EVENT, params: {}});

      assert.equal((await until(() => client.events[0])).method, PLUGIN_EVENT);
    });

    it('should forward a subscription with user contexts to a shared event as it is', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const frame = '{"id":1,"method":"session.subscribe","params":{"events":["log.entryAdded"],"userContexts":["u"]}}';
      client.sendRaw(frame);
      await until(() => client.messages.length);

      assert.deepEqual(upstream.frames, [frame]);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should not send anything upstream if the local part fails', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const response = await client.subscribe([CLOCK, NETWORK], {contexts: 'nope'});

      assert.equal(response.type, 'error');
      assert.equal(response.error, 'invalid argument');
      assert.deepEqual(upstream.frames, []);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should roll the local part back if upstream rejects the subscription', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const response = await client.subscribe(['log.entryAdded', 'unknown.event']);

      assert.equal(response.type, 'error');
      assert.equal(response.error, 'invalid argument');
      assert.match(response.message, /unknown event unknown.event/);
      assert.deepEqual(upstream.methods, ['session.subscribe']);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should send the response before the events of the new subscription', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.afterSubscribe = [{type: 'event', method: 'log.entryAdded', params: {type: 'console'}}];
      const response = await client.subscribe(['log.entryAdded']);
      await until(() => client.events.length);

      assert.ok(client.messages.indexOf(response) < client.messages.indexOf(client.events[0]));
    });

    it('should not block the other commands while a subscription is pending', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      let release!: () => void;
      upstream.holdSubscribe = new Promise<void>((resolve) => (release = resolve));
      const pending = client.subscribe(['log.entryAdded']);
      const other = await client.request('browsingContext.getTree');

      assert.deepEqual(other.result, {echo: 'browsingContext.getTree'});
      release();
      assert.equal((await pending).type, 'success');
    });
  });

  describe('unsubscribe', function () {
    it('should remove both parts of a merged subscription by its id', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      const response = await client.request('session.unsubscribe', {subscriptions: [id]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
      driver.eventEmitter.emit('bidiEvent', {method: 'log.entryAdded', params: {}});
      upstream.emit('log.entryAdded');
      await settle();
      assert.deepEqual(client.events, []);
    });

    it('should accept an id that is repeated', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      const response = await client.request('session.unsubscribe', {subscriptions: [id, id]});

      assert.equal(response.type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should remove a local subscription by its id without involving upstream', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      const response = await client.request('session.unsubscribe', {subscriptions: [id]});

      assert.equal(response.type, 'success');
      assert.deepEqual(upstream.frames, []);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should forward the unsubscription of an upstream subscription untouched', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([NETWORK]));
      const frame = `{"id":9,"method":"session.unsubscribe","params":{"subscriptions":["${id}"]}}`;
      client.sendRaw(frame);
      const response = await until(() => client.messages.find((m) => m.id === 9));

      assert.equal(response.type, 'success');
      assert.equal(upstream.frames.at(-1), frame);
    });

    it('should handle the ids of both kinds in one command', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const merged = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      const remote = subscriptionIdOf(await client.subscribe([NETWORK]));
      const response = await client.request('session.unsubscribe', {subscriptions: [merged, remote]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should remove the upstream partner of a local subscription that has expired', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const merged = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      // the legacy form leaves the emptied local subscription registered, until its slot is needed
      await client.request('session.unsubscribe', {events: ['log.entryAdded']});
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        assert.equal((await client.subscribe([CLOCK])).type, 'success');
      }
      const response = await client.request('session.unsubscribe', {subscriptions: [merged]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should not remove active subscriptions if another id of the request has expired', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const expired = subscriptionIdOf(await client.subscribe([CLOCK]));
      await client.request('session.unsubscribe', {events: [CLOCK]});
      let active = '';
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        active = subscriptionIdOf(await client.subscribe([CLOCK]));
      }
      const response = await client.request('session.unsubscribe', {subscriptions: [expired, active]});

      assert.equal(response.type, 'error');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [active]})).type, 'success');
    });

    it('should not remove anything if the ids are combined with contexts', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      const response = await client.request('session.unsubscribe', {subscriptions: [id], contexts: ['NATIVE_APP']});

      assert.equal(response.type, 'error');
      assert.deepEqual(upstream.methods, ['session.unsubscribe']);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
    });

    it('should fail on an unknown id and keep the local subscription', async function () {
      const {upstream, driver, emitClock, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      const response = await client.request('session.unsubscribe', {subscriptions: [id, 'unknown']});

      assert.equal(response.type, 'error');
      assert.match(response.message, /no such subscription unknown/);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
      emitClock();
      assert.equal((await until(() => client.events[0])).method, CLOCK);
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should succeed if the upstream partner is gone already and remove the others', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      const second = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      // as if another connection of the session had removed it
      upstream.subscriptions.delete([...upstream.subscriptions.keys()][0]);
      const response = await client.request('session.unsubscribe', {subscriptions: [first, second]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should keep the upstream partner mapped if its removal fails, so that the id can be retried', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      upstream.failUnsubscribe = true;
      const failed = await client.request('session.unsubscribe', {subscriptions: [id]});
      upstream.failUnsubscribe = false;

      assert.equal(failed.type, 'error');
      assert.match(failed.message, /try later/);
      assert.equal(upstream.subscriptions.size, 1);
      assert.deepEqual(driver.bidiEventSubs, {});
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should remove both parts by the names of the events', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe(['log.entryAdded', CLOCK]);
      const response = await client.request('session.unsubscribe', {events: ['log.entryAdded', CLOCK]});

      assert.equal(response.type, 'success');
      assert.deepEqual(upstream.frames.at(-1) && JSON.parse(upstream.frames.at(-1) as string).params, {
        events: ['log.entryAdded'],
      });
      driver.eventEmitter.emit('bidiEvent', {method: CLOCK, params: {}});
      await settle();
      assert.deepEqual(client.events, []);
    });

    it('should forward the unsubscription by the names of upstream events untouched', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      await client.subscribe([NETWORK]);
      const frame = `{"id":9,"method":"session.unsubscribe","params":{"events":["${NETWORK}"]}}`;
      client.sendRaw(frame);
      await until(() => client.messages.find((m) => m.id === 9));

      assert.equal(upstream.frames.at(-1), frame);
    });
  });

  describe('connections of one session', function () {
    it('should deliver the events of Appium only to the connections that have subscribed', async function () {
      const {emitClock, connect} = await setup();
      const subscribed = await connect();
      const other = await connect();
      await subscribed.subscribe([CLOCK]);
      emitClock();
      await until(() => subscribed.events[0]);
      await settle();

      assert.equal(other.events.length, 0);
      await other.subscribe([CLOCK]);
      emitClock();
      await until(() => other.events[0]);
      assert.equal(subscribed.events.length, 2);
    });
  });

  describe('unsubscribe by the names of the events', function () {
    it('should leave the subscriptions of the other connections alone', async function () {
      const {driver, emitClock, connect} = await setup();
      const first = await connect();
      const second = await connect();
      await first.subscribe([CLOCK]);
      await second.subscribe([CLOCK]);
      await first.request('session.unsubscribe', {events: [CLOCK]});
      emitClock();
      await until(() => second.events[0]);
      await settle();

      assert.equal(first.events.length, 0);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
    });

    it('should leave the subscriptions of the other channels alone, and send the channel upstream', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      await client.requestOnChannel('session.subscribe', {events: [CLOCK, 'log.entryAdded']}, 'a');
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'b');
      await client.requestOnChannel('session.unsubscribe', {events: [CLOCK, 'log.entryAdded']}, 'a');
      emitClock();
      await until(() => client.events[0]);
      await settle();

      assert.deepEqual(
        client.events.map((e) => e['goog:channel']),
        ['b'],
      );
      assert.equal(JSON.parse(upstream.frames.at(-1) as string)['goog:channel'], 'a');
    });

    it('should keep the contexts that are not removed, and the other events of the subscription', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: ['NATIVE_APP', 'WEBVIEW']});
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: ['NATIVE_APP']});
      const emit = (method: string, context: string) =>
        driver.eventEmitter.emit('bidiEvent', {method, context, params: {}});
      emit(CLOCK, 'NATIVE_APP');
      emit(CLOCK, 'WEBVIEW');
      emit(PLUGIN_EVENT, 'NATIVE_APP');
      await until(() => client.events.length >= 2);
      await settle();

      assert.deepEqual(
        client.events.map((e) => [e.method, e.context]),
        [
          [CLOCK, 'WEBVIEW'],
          [PLUGIN_EVENT, 'NATIVE_APP'],
        ],
      );
    });

    it('should keep the remaining events when the driver has no free slot besides the one it gets back', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      for (let i = 0; i < MAX_SUBSCRIPTIONS - 1; i++) {
        await client.subscribe([CLOCK]);
      }
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: ['NATIVE_APP', 'WEBVIEW']});
      const response = await client.request('session.unsubscribe', {events: [CLOCK], contexts: ['NATIVE_APP']});

      assert.equal(response.type, 'success');
      assert.ok(driver.bidiEventSubs[PLUGIN_EVENT]);
    });

    it('should not charge the removed pairs of an event and a context to the driver', async function () {
      const {connect} = await setup();
      const client = await connect();
      const contexts = Array.from({length: 500}, (_, i) => `c${i}`);
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts});
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: contexts.slice(0, 499)});

      assert.equal((await client.subscribe([CLOCK])).type, 'success');
    });

    it('should replace the parts of all the subscriptions even if one replacement fails', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT]);
      await client.subscribe([CLOCK, PLUGIN_EVENT]);
      driver.failLocalSubscribe = true;
      const response = await client.request('session.unsubscribe', {events: [CLOCK]});

      assert.equal(response.type, 'error');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should merge the split parts of a subscription if the client needs their slots', async function () {
      const {connect} = await setup();
      const client = await connect();
      for (let i = 0; i < MAX_SUBSCRIPTIONS - 2; i++) {
        await client.subscribe([CLOCK]);
      }
      const contexts = Array.from({length: 400}, (_, i) => `c${i}`);
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts});
      // the subscription takes two slots of the driver now
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: contexts.slice(0, 399)});

      assert.equal((await client.subscribe([CLOCK])).type, 'success');
    });

    it('should keep the split parts of a subscription if their merge does not fit the driver', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      for (let i = 0; i < MAX_SUBSCRIPTIONS - 3; i++) {
        await client.subscribe([CLOCK]);
      }
      const names = (n: number) => Array.from({length: n}, (_, i) => `c${i}`);
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: names(450)});
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: names(449)});
      await client.subscribe([PLUGIN_EVENT], {contexts: names(400)});
      const response = await client.subscribe([CLOCK]);
      driver.eventEmitter.emit('bidiEvent', {method: PLUGIN_EVENT, context: 'c5', params: {}});

      assert.equal(response.type, 'error');
      await until(() => client.events[0]);
    });

    it('should remove the merged part of a subscription that completes after the connection had closed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      for (let i = 0; i < MAX_SUBSCRIPTIONS - 2; i++) {
        await client.subscribe([CLOCK]);
      }
      const contexts = Array.from({length: 400}, (_, i) => `c${i}`);
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts});
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: contexts.slice(0, 399)});
      let release!: () => void;
      driver.holdLocalSubscribe = new Promise<void>((resolve) => (release = resolve));
      // the second call is the merge, the first one is refused
      driver.holdFromCall = driver.localSubscribeCalls + 2;
      client.sendRaw(JSON.stringify({id: 99, method: 'session.subscribe', params: {events: [CLOCK]}}));
      await until(() => driver.localSubscribeCalls >= driver.holdFromCall);
      client.ws.close();
      await settle();
      release();
      await settle();

      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should not change anything if the request does not pass the checks of the driver', async function () {
      const {emitClock, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK]);
      const response = await client.request('session.unsubscribe', {
        events: [CLOCK],
        contexts: Array.from({length: 1001}, () => ''),
      });
      emitClock();

      assert.equal(response.type, 'error');
      assert.equal(response.error, 'invalid argument');
      await until(() => client.events[0]);
    });

    it('should remove the replacement of a subscription that completes after the connection had closed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: ['NATIVE_APP', 'WEBVIEW']});
      let release!: () => void;
      driver.holdLocalSubscribe = new Promise<void>((resolve) => (release = resolve));
      client.sendRaw(
        JSON.stringify({id: 9, method: 'session.unsubscribe', params: {events: [CLOCK], contexts: ['NATIVE_APP']}}),
      );
      await until(() => !Object.keys(driver.bidiEventSubs).length);
      client.ws.close();
      await settle();
      release();
      await settle();

      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should not accumulate the emptied subscriptions', async function () {
      const {connect} = await setup();
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe([CLOCK]));
      await client.request('session.unsubscribe', {events: [CLOCK]});
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        await client.subscribe([CLOCK]);
        await client.request('session.unsubscribe', {events: [CLOCK]});
      }

      // the oldest emptied subscription has given way, as in the driver
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'error');
    });

    it('should not release an emptied subscription for a request that fails', async function () {
      const {connect} = await setup();
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe([CLOCK]));
      await client.request('session.unsubscribe', {events: [CLOCK]});
      for (let i = 0; i < MAX_SUBSCRIPTIONS - 1; i++) {
        await client.subscribe([CLOCK]);
        await client.request('session.unsubscribe', {events: [CLOCK]});
      }
      assert.equal((await client.subscribe([CLOCK], {contexts: 'no'})).type, 'error');

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'success');
    });
  });

  describe('channels', function () {
    const CHANNEL = 'my-channel';

    it('should keep the order of the events on every channel', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'a');
      await client.requestOnChannel('session.subscribe', {events: ['appium:clock']}, 'b');
      // the first one is written to two channels, the second one to the channel b only
      driver.eventEmitter.emit('bidiEvent', {method: CLOCK, params: {}});
      driver.eventEmitter.emit('bidiEvent', {method: 'appium:clock.other', params: {}});
      await until(() => client.events.length >= 3);
      await settle();

      assert.deepEqual(
        client.events.filter((e) => e['goog:channel'] === 'b').map((e) => e.method),
        [CLOCK, 'appium:clock.other'],
      );
    });

    it('should keep goog:channel on the upstream command, the responses and the events', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      const response = await client.requestOnChannel('session.subscribe', {events: ['log.entryAdded', CLOCK]}, CHANNEL);
      emitClock();
      await until(() => client.events[0]);

      assert.equal(JSON.parse(upstream.frames[0])['goog:channel'], CHANNEL);
      assert.equal(response['goog:channel'], CHANNEL);
      assert.equal(client.events[0]['goog:channel'], CHANNEL);
      const unsubscribed = await client.requestOnChannel(
        'session.unsubscribe',
        {subscriptions: [subscriptionIdOf(response)]},
        CHANNEL,
      );
      assert.equal(unsubscribed['goog:channel'], CHANNEL);
    });

    it('should deliver an event once per channel of the matching subscriptions', async function () {
      const {emitClock, connect} = await setup();
      const client = await connect();
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'a');
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'b');
      await client.subscribe([CLOCK]);
      emitClock();
      await until(() => client.events.length >= 3);

      assert.deepEqual(new Set(client.events.map((e) => e['goog:channel'])), new Set(['a', 'b', undefined]));
    });
  });

  describe('closing', function () {
    it('should remove the local subscriptions of the closed connection only', async function () {
      const {driver, connect} = await setup();
      const closing = await connect();
      const staying = await connect();
      await closing.subscribe([CLOCK]);
      await staying.subscribe(['log.entryAdded']);
      closing.ws.close();

      await until(() => !(CLOCK in driver.bidiEventSubs));
      assert.deepEqual(Object.keys(driver.bidiEventSubs), ['log.entryAdded']);
    });

    it('should remove the local subscription that was being made when the connection closed', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      upstream.holdSubscribe = new Promise(() => {});
      client.sendRaw(JSON.stringify({id: 1, method: 'session.subscribe', params: {events: ['log.entryAdded']}}));
      await until(() => Object.keys(driver.bidiEventSubs).length);
      client.ws.close();

      await until(() => !Object.keys(driver.bidiEventSubs).length);
    });

    it('should remove a local subscription that was completed after the connection had closed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      let release!: () => void;
      driver.holdLocalSubscribe = new Promise<void>((resolve) => (release = resolve));
      client.sendRaw(JSON.stringify({id: 1, method: 'session.subscribe', params: {events: [CLOCK]}}));
      await settle();
      client.ws.close();
      await settle();
      release();

      await until(() => !Object.keys(driver.bidiEventSubs).length);
      await settle();
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should leave the subscriptions to the session when it is deleted', async function () {
      const {appium, driver, onBidiMessageSpy, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK]);
      const callsBefore = onBidiMessageSpy.callCount;
      cleanupBidiSockets.call(appium as unknown as AppiumDriver, SESSION_ID);
      await until(() => client.ws.readyState === WebSocket.CLOSED);
      await settle();

      assert.equal(onBidiMessageSpy.callCount, callsBefore);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
    });
  });
});
