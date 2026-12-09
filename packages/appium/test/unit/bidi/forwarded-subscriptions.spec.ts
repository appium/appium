import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import {afterEach, describe, it} from 'node:test';

import {BaseDriver} from '@appium/base-driver';
import {BasePlugin} from '@appium/base-plugin';
import sinon from 'sinon';
import {type RawData, WebSocket, WebSocketServer} from 'ws';

import type {AppiumDriver} from '../../../lib/appium.js';
import {cleanupBidiSockets, onBidiConnection, onBidiMessage} from '../../../lib/bidi/commands.js';
import {BidiUpstreamChannel} from '../../../lib/bidi/upstream.js';

const SESSION_ID = 'forwarded-session';
// the limit of the subscriptions of a driver
const MAX_SUBSCRIPTIONS = 100;
// the limit of the records of the subscriptions that are forwarded untouched
const MAX_RAW_RECORDS = 1000;
const CLOCK = 'appium:clock.currentTime';
const PLUGIN_EVENT = 'appium:fake.pluginThingRetrieved';
const NETWORK = 'network.beforeRequestSent';
const RESPONSE = 'network.responseCompleted';
const CDP_REQUEST = 'goog:cdp.Network.requestWillBeSent';
const CDP_RESPONSE = 'goog:cdp.Network.responseReceived';
const UPSTREAM_EVENTS = new Set([NETWORK, RESPONSE, 'log.entryAdded', CDP_REQUEST, CDP_RESPONSE]);
// a subscribed module is stored as its events, as Chromium does
const MODULE_EVENTS: Record<string, string[]> = {
  network: [NETWORK, RESPONSE],
  'goog:cdp': [CDP_REQUEST, CDP_RESPONSE],
};
const UPSTREAM_MODULES = new Set(['network', 'log', 'goog:cdp']);

type Message = Record<string, any>;

function contextsOf(contexts?: string[]): string[] {
  return contexts?.length ? contexts : [''];
}

class ForwardedDriver extends BaseDriver<any> {
  /** Delay the local `session.subscribe` until resolved */
  holdLocalSubscribe: Promise<void> | null = null;
  /** Reject the local `session.unsubscribe` while set */
  failLocalUnsubscribe = false;
  /** Reject the local `session.subscribe` while set */
  failLocalSubscribe = false;
  /** Delay the local `session.unsubscribe` until settled; a rejection fails it */
  holdLocalUnsubscribe: Promise<void> | null = null;
  /** The number of the calls of the local `session.subscribe` so far, and the first one that fails */
  localSubscribes = 0;
  /** The arguments of the calls of the local `session.subscribe` */
  readonly subscribeArgs: unknown[][] = [];
  failLocalSubscribeFrom = Infinity;

  constructor(private readonly url: string) {
    super();
  }
  override async bidiSubscribe(...args: Parameters<BaseDriver<any>['bidiSubscribe']>) {
    const call = ++this.localSubscribes;
    this.subscribeArgs.push(args);
    // the base driver does not support user contexts, which this one only records
    if (args[2]) {
      args = [args[0], undefined, undefined];
    }
    await this.holdLocalSubscribe;
    if (this.failLocalSubscribe || call >= this.failLocalSubscribeFrom) {
      throw new Error('try later');
    }
    return await super.bidiSubscribe(...args);
  }
  override async bidiUnsubscribe(...args: Parameters<BaseDriver<any>['bidiUnsubscribe']>) {
    await this.holdLocalUnsubscribe;
    if (this.failLocalUnsubscribe) {
      throw new Error('try later');
    }
    return await super.bidiUnsubscribe(...args);
  }
  override get bidiProxyUrl(): string {
    return this.url;
  }
  override get bidiProxyChannelKey(): string {
    return 'test:channel';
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
  /** Answer `session.subscribe` without an id, like Chromedriver 133 */
  omitSubscriptionId = false;
  /** Answer `session.unsubscribe` with a transient error and keep the subscriptions */
  failUnsubscribe = false;
  /** Answer `session.subscribe` with a transient error */
  failSubscribe = false;
  /** Delay the answers to `session.unsubscribe` until released */
  holdUnsubscribe: Promise<void> | null = null;
  private counter = 0;
  // the contexts that each event of the subscriptions is in; a removal by name only finds the ones of its own
  private readonly contexts = new Map<string, Map<string, string[]>>();
  private readonly closed = new Set<string>();
  /** The browsing contexts that `browsingContext.getTree` returns (all are top-level) */
  openContexts: string[] | null = null;
  holdTreeResponse: Promise<void> | null = null;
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
  emit(method: string, params: object = {}, context?: string): void {
    const covered = [...this.contexts.values()].some((events) =>
      [method, method.split('.')[0]].some((name) =>
        events.get(name)?.some((c) => context === undefined || c === '' || c === context),
      ),
    );
    if (!covered) {
      return;
    }
    for (const socket of this.sockets) {
      socket.send(JSON.stringify({type: 'event', method, params}));
    }
  }

  /** Close a browsing context: its subscriptions go, and the commands for it fail */
  closeContext(context: string): void {
    this.closed.add(context);
    for (const [id, events] of this.contexts) {
      for (const [name, list] of events) {
        const left = list.filter((c) => c !== context);
        left.length ? events.set(name, left) : events.delete(name);
      }
      events.size ? this.subscriptions.set(id, [...events.keys()]) : this.subscriptions.delete(id);
      events.size || this.contexts.delete(id);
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
    if (
      ['session.subscribe', 'session.unsubscribe'].includes(method) &&
      params?.contexts?.some((c: string) => this.closed.has(c))
    ) {
      return socket.send(JSON.stringify({type: 'error', id, error: 'no such frame', message: 'no such context'}));
    }
    if (method === 'session.subscribe' && this.failSubscribe) {
      return socket.send(JSON.stringify({type: 'error', id, error: 'unknown error', message: 'try later'}));
    }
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
      this.subscriptions.set(
        subscription,
        events.flatMap((e: string) => MODULE_EVENTS[e] ?? [e]),
      );
      this.contexts.set(
        subscription,
        new Map(
          this.subscriptions.get(subscription)!.map((e) => [e, contextsOf(params.contexts)] as [string, string[]]),
        ),
      );
      socket.send(JSON.stringify({type: 'success', id, result: this.omitSubscriptionId ? {} : {subscription}}));
      this.afterSubscribe.forEach((frame) => socket.send(JSON.stringify(frame)));
    } else if (method === 'session.unsubscribe' && (await this.holdUnsubscribe, this.failUnsubscribe)) {
      socket.send(JSON.stringify({type: 'error', id, error: 'unknown error', message: 'try later'}));
    } else if (method === 'session.unsubscribe' && Array.isArray(params?.events)) {
      // like Chromium, fail if an event matches no subscription in the contexts
      const removal = contextsOf(params.contexts);
      const names: string[] = params.events.flatMap((e: string) => MODULE_EVENTS[e] ?? [e]);
      const found = (name: string) =>
        removal.every((c) => [...this.contexts.values()].some((events) => events.get(name)?.includes(c)));
      const missing = names.find((name) => !found(name));
      if (missing) {
        return error(`no subscription for ${missing}`);
      }
      for (const [id, events] of this.contexts) {
        for (const name of names) {
          const left = events.get(name)?.filter((c) => !removal.includes(c));
          left?.length ? events.set(name, left) : events.delete(name);
        }
        events.size ? this.subscriptions.set(id, [...events.keys()]) : this.subscriptions.delete(id);
        events.size || this.contexts.delete(id);
      }
      socket.send(JSON.stringify({type: 'success', id, result: {}}));
    } else if (method === 'session.unsubscribe' && params?.subscriptions) {
      const unknown = params.subscriptions.find((s: string) => !this.subscriptions.has(s));
      if (unknown) {
        return error(`no such subscription ${unknown}`);
      }
      params.subscriptions.forEach((s: string) => {
        this.subscriptions.delete(s);
        this.contexts.delete(s);
      });
      socket.send(JSON.stringify({type: 'success', id, result: {}}));
    } else if (method === 'browsingContext.getTree' && this.openContexts) {
      const contexts = this.openContexts.map((context) => ({context, children: []}));
      await this.holdTreeResponse;
      socket.send(JSON.stringify({type: 'success', id, result: {contexts}}));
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

  /** Send a command with the given `test:channel` and wait for the response with its id */
  async requestOnChannel(method: string, params: object, channel: string): Promise<Message> {
    const id = this.nextId++;
    this.sendRaw(JSON.stringify({id, method, params, 'test:channel': channel}));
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

    it('should reject a list of events that is too long before it is split', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const response = await client.subscribe([...Array.from({length: 1000}, () => CLOCK), NETWORK]);

      assert.equal(response.error, 'invalid argument');
      assert.deepEqual(driver.bidiEventSubs, {});
      assert.deepEqual(upstream.methods, []);
    });

    it('should leave a command with a malformed id to the upstream server', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      for (const id of [-1, 1.5]) {
        client.sendRaw(JSON.stringify({id, method: 'session.subscribe', params: {events: [CLOCK, 'log.entryAdded']}}));
      }
      await until(() => upstream.frames.length >= 2);

      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should run the subscription commands one after another', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      let release!: () => void;
      upstream.holdSubscribe = new Promise<void>((resolve) => (release = resolve));
      client.sendRaw(JSON.stringify({id: 1, method: 'session.subscribe', params: {events: ['log.entryAdded']}}));
      await until(() => upstream.methods.length);
      client.sendRaw(JSON.stringify({id: 2, method: 'session.unsubscribe', params: {events: ['log.entryAdded']}}));
      await settle();
      assert.equal(client.messages.length, 0);
      release();

      await until(() => client.messages.length >= 2);
      assert.deepEqual(
        client.messages.map((m) => m.id),
        [1, 2],
      );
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

    it('should remove the upstream part of a merged subscription that the server gave no id', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      assert.equal(upstream.subscriptions.size, 1);
      const response = await client.request('session.unsubscribe', {subscriptions: [id]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should keep the browser events of the other subscriptions if the server gave no ids', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const first = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      await client.subscribe(['log.entryAdded']);
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'success');
      upstream.emit('log.entryAdded');

      assert.equal((await until(() => client.events[0])).method, 'log.entryAdded');
    });

    it('should restore a surviving subscription only once after a batch removal', async function () {
      const {upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
      const second = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
      await client.subscribe([NETWORK]);
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first, second]})).type, 'success');
      assert.equal(upstream.methods.slice(frames).filter((method) => method === 'session.subscribe').length, 1);
      upstream.emit(NETWORK);
      assert.equal((await until(() => client.events[0])).method, NETWORK);
    });

    it('should restore the other subscriptions with their contexts if the server gave no ids', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const first = subscriptionIdOf(await client.subscribe(['log.entryAdded'], {contexts: ['tab-1']}));
      await client.subscribe(['log.entryAdded'], {contexts: ['tab-1']});
      await client.request('session.unsubscribe', {subscriptions: [first]});

      assert.deepEqual(JSON.parse(upstream.frames.at(-1) as string).params, {
        events: ['log.entryAdded'],
        contexts: ['tab-1'],
      });
    });

    it('should report a failed restore of another subscription and finish it when the request is sent again', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK]);
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
      upstream.failSubscribe = true;
      const failed = await client.request('session.unsubscribe', {subscriptions: [mixed]});
      upstream.failSubscribe = false;
      const retried = await client.request('session.unsubscribe', {subscriptions: [mixed]});

      assert.equal(failed.type, 'error');
      assert.equal(retried.type, 'success');
      upstream.emit(NETWORK);
      assert.equal((await until(() => client.events[0])).method, NETWORK);
    });

    it('should honor a by-name removal received before a mixed subscribe finishes sending', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const gate = Promise.withResolvers<void>();
      const execute = BidiUpstreamChannel.prototype.execute;
      const stub = sinon.stub(BidiUpstreamChannel.prototype, 'execute').callsFake(async function (
        this: BidiUpstreamChannel,
        ...args: Parameters<typeof execute>
      ) {
        const result = await execute.call(this, ...args);
        if (args[0] === 'session.subscribe') {
          await gate.promise;
        }
        return result;
      });
      try {
        const mixed = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
        assert.equal((await client.request('session.unsubscribe', {events: [NETWORK]})).type, 'success');
        assert.equal((await client.subscribe([NETWORK])).type, 'success');
        const frames = upstream.frames.length;
        gate.resolve();
        assert.equal((await client.request('session.unsubscribe', {subscriptions: [mixed]})).type, 'success');
        // Removing the remaining local part must leave the newer browser subscription alone.
        assert.equal(upstream.frames.length, frames);
        upstream.emit(NETWORK);
        assert.equal((await until(() => client.events[0])).method, NETWORK);
      } finally {
        gate.resolve();
        stub.restore();
      }
    });

    it('should keep a failed upstream restore independent of local-only removals', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK]);
      const owner = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
      const independent = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT]));

      upstream.failSubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [owner]})).type, 'error');
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [independent]})).type, 'success');
      assert.equal(upstream.frames.length, frames);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);

      upstream.failSubscribe = false;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [owner]})).type, 'success');
      upstream.emit(NETWORK);
      assert.equal((await until(() => client.events[0])).method, NETWORK);
    });

    it('should recover an interrupted restore on a later upstream removal', async function () {
      const {upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      await client.subscribe([NETWORK]);
      const first = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK]));
      const second = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      upstream.failSubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'error');
      upstream.failSubscribe = false;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [second]})).type, 'success');
      upstream.emit(NETWORK);
      assert.equal((await until(() => client.events[0])).method, NETWORK);
    });

    it('should not restore what was removed by name if the server gave no ids', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe(['log.entryAdded']);
      await client.subscribe(['log.entryAdded']);
      await client.request('session.unsubscribe', {events: ['log.entryAdded']});
      const third = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      await client.request('session.unsubscribe', {subscriptions: [third]});

      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should remove the other events of an upstream part without an id if one is gone already', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK, 'goog:cdp.Network.requestWillBeSent']));
      await client.request('session.unsubscribe', {events: [NETWORK]});
      assert.equal(upstream.subscriptions.size, 1);

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should remove a module of an upstream part without an id after some of its events were removed', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, 'network']));
      await client.request('session.unsubscribe', {events: [NETWORK]});
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');

      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should remove the upstream part without an id in its contexts', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE], {contexts: ['tab-1']}));
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');

      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should remove the events of an upstream part without an id in its contexts one by one', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, NETWORK, RESPONSE], {contexts: ['tab-1']}));
      await client.request('session.unsubscribe', {events: [NETWORK], contexts: ['tab-1']});
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');

      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should keep a browser subscription that the server gave no id when a mixed one is removed', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([RESPONSE]);
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [mixed]})).type, 'success');
      upstream.emit(RESPONSE);

      assert.equal((await until(() => client.events[0])).method, RESPONSE);
    });

    it('should not bring back the events removed from a module when it is restored', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe(['network']);
      await client.request('session.unsubscribe', {events: [NETWORK]});
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});
      const events = [...upstream.subscriptions.values()].flat();

      assert.deepEqual(events, [RESPONSE]);
    });

    it('should remove the contexts that are left of an upstream part without an id', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE], {contexts: ['tab-1', 'tab-2']}));
      await client.request('session.unsubscribe', {events: [RESPONSE], contexts: ['tab-1']});
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      upstream.emit(RESPONSE, {}, 'tab-2');

      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(client.events, []);
    });

    it('should keep the scoped subscriptions when a global one is removed by name', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([RESPONSE], {contexts: ['tab-1']});
      await client.subscribe([RESPONSE]);
      await client.request('session.unsubscribe', {events: [RESPONSE]});
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE], {contexts: ['tab-1']}));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});
      upstream.emit(RESPONSE, {}, 'tab-1');

      assert.equal((await until(() => client.events[0])).method, RESPONSE);
    });

    it('should keep the coverage of a browser subscription after many others for the same event', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([RESPONSE]);
      for (let i = 0; i < MAX_RAW_RECORDS + 5; i++) {
        await client.subscribe([NETWORK], {'test:nonce': i});
      }
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});
      upstream.emit(RESPONSE);

      assert.equal((await until(() => client.events[0])).method, RESPONSE);
    });

    it('should bring back the removed events of a module that is subscribed again', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe(['goog:cdp']);
      await client.request('session.unsubscribe', {events: [CDP_REQUEST]});
      await client.subscribe(['goog:cdp']);
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, CDP_RESPONSE]));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});

      assert.ok([...upstream.subscriptions.values()].flat().includes(CDP_REQUEST));
    });

    it('should count a context that is repeated in a subscription once against the limit of records', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const contexts = Array.from({length: MAX_RAW_RECORDS - 1}, (_, i) => `tab-${i}`);
      await client.subscribe([NETWORK], {contexts});
      const response = await client.subscribe([NETWORK], {contexts: ['one-more', 'one-more']});

      assert.equal(response.type, 'success');
    });

    it('should not let two subscriptions in flight take the last record', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK], {contexts: Array.from({length: MAX_RAW_RECORDS - 1}, (_, i) => `tab-${i}`)});
      let release!: () => void;
      upstream.holdSubscribe = new Promise<void>((resolve) => (release = resolve));
      const first = client.requestOnChannel('session.subscribe', {events: [RESPONSE], contexts: ['a']}, 'a');
      await until(() => upstream.frames.length > 1);
      const second = await client.requestOnChannel('session.subscribe', {events: [RESPONSE], contexts: ['b']}, 'b');
      release();

      assert.equal(second.type, 'error');
      assert.equal((await first).type, 'success');
    });

    it('should keep counting a record whose subscription is in flight while it is unsubscribed', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK], {contexts: Array.from({length: MAX_RAW_RECORDS}, (_, i) => `tab-${i}`)});
      let release!: () => void;
      upstream.holdSubscribe = new Promise<void>((resolve) => (release = resolve));
      const repeated = client.subscribe([RESPONSE], {contexts: ['tab-0']});
      await until(() => upstream.frames.length > 1);
      await client.request('session.unsubscribe', {events: [NETWORK], contexts: ['tab-0']});
      upstream.holdSubscribe = null;
      const other = await client.subscribe([NETWORK], {contexts: ['other']});
      release();

      assert.equal(other.type, 'error');
      assert.equal((await repeated).type, 'success');
    });

    it('should count a record that is saved and reserved once', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK], {contexts: Array.from({length: MAX_RAW_RECORDS - 2}, (_, i) => `tab-${i}`)});
      let releaseFirst!: () => void;
      let releaseSecond!: () => void;
      const params = {events: [RESPONSE], contexts: ['x']};
      upstream.holdSubscribe = new Promise<void>((resolve) => (releaseFirst = resolve));
      const first = client.requestOnChannel('session.subscribe', params, 'a');
      await until(() => upstream.frames.length > 1);
      upstream.holdSubscribe = new Promise<void>((resolve) => (releaseSecond = resolve));
      const second = client.requestOnChannel('session.subscribe', params, 'a');
      await until(() => upstream.frames.length > 2);
      releaseFirst();
      await first;
      upstream.holdSubscribe = null;
      const third = await client.requestOnChannel('session.subscribe', {events: [RESPONSE], contexts: ['y']}, 'a');
      releaseSecond();

      assert.equal(third.type, 'success');
      assert.equal((await second).type, 'success');
    });

    it('should share a record between user contexts that differ in order and repeats only', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([NETWORK], {contexts: Array.from({length: MAX_RAW_RECORDS - 1}, (_, i) => `tab-${i}`)});
      await client.subscribe([NETWORK], {userContexts: ['u1', 'u2']});
      const reordered = await client.subscribe([RESPONSE], {userContexts: ['u2', 'u1', 'u2']});
      const other = await client.subscribe([RESPONSE], {userContexts: ['u3']});

      assert.equal(reordered.type, 'success');
      assert.equal(other.type, 'error');
    });

    it('should free the records of the browsing contexts that are gone', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      upstream.openContexts = ['live'];
      await client.subscribe([NETWORK], {contexts: Array.from({length: MAX_RAW_RECORDS}, (_, i) => `gone-${i}`)});
      const response = await client.subscribe([RESPONSE], {contexts: ['live']});

      assert.equal(response.type, 'success');
    });

    it('should keep records created after a quota lookup started', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const tabs = Array.from({length: MAX_RAW_RECORDS}, (_, i) => `tab-${i}`);
      upstream.openContexts = tabs;
      await client.subscribe([NETWORK], {contexts: tabs});
      const gate = Promise.withResolvers<void>();
      upstream.holdTreeResponse = gate.promise;
      const waiting = client.subscribe([NETWORK], {contexts: ['waiting']});
      await until(() => upstream.methods.includes('browsingContext.getTree'));
      await client.request('session.unsubscribe', {events: [NETWORK], contexts: [tabs[0]]});
      assert.equal((await client.subscribe([RESPONSE], {contexts: ['new-tab']})).type, 'success');
      gate.resolve();
      assert.equal((await waiting).type, 'error');
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE], {contexts: ['new-tab']}));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});
      upstream.emit(RESPONSE, {}, 'new-tab');
      assert.equal((await until(() => client.events[0])).method, RESPONSE);
    });

    it('should use the subscription ID learned during a quota lookup', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const gate = Promise.withResolvers<void>();
      upstream.holdTreeResponse = gate.promise;
      upstream.openContexts = [];
      const waiting = client.subscribe([NETWORK], {
        contexts: Array.from({length: MAX_RAW_RECORDS + 1}, (_, i) => `tab-${i}`),
      });
      await until(() => upstream.methods.includes('browsingContext.getTree'));
      assert.ok(subscriptionIdOf(await client.subscribe([RESPONSE])));
      gate.resolve();
      assert.ok(subscriptionIdOf(await waiting));
    });

    it('should not limit the subscriptions if the server returns subscription ids', async function () {
      const {connect} = await setup();
      const client = await connect();
      await client.subscribe([NETWORK]);
      const contexts = Array.from({length: MAX_RAW_RECORDS + 1}, (_, i) => `tab-${i}`);

      assert.equal((await client.subscribe([NETWORK], {contexts})).type, 'success');
    });

    it('should finish removing an upstream part without an id in the contexts that are left', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const id = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE], {contexts: ['tab-1', 'tab-2']}));
      upstream.closeContext('tab-2');

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should reject the subscriptions beyond the limit of records without forwarding them', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([RESPONSE]);
      const contexts = Array.from({length: MAX_RAW_RECORDS - 1}, (_, i) => `tab-${i}`);
      assert.equal((await client.subscribe([NETWORK], {contexts})).type, 'success');
      const frames = upstream.frames.length;
      const response = await client.subscribe([NETWORK], {contexts: ['one-more']});
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      await client.request('session.unsubscribe', {subscriptions: [mixed]});
      upstream.emit(RESPONSE);

      assert.equal(response.type, 'error');
      assert.equal(upstream.frames.length > frames, true);
      assert.equal(
        upstream.frames.slice(frames).some((f) => f.includes('one-more')),
        false,
      );
      assert.equal((await until(() => client.events[0])).method, RESPONSE);
    });

    it('should not restore a browser subscription that the client has removed by name', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      await client.subscribe([RESPONSE]);
      const mixed = subscriptionIdOf(await client.subscribe([CLOCK, RESPONSE]));
      await client.request('session.unsubscribe', {events: [RESPONSE]});
      await client.subscribe([CLOCK, RESPONSE]);
      await client.request('session.unsubscribe', {subscriptions: [mixed]});

      assert.equal(upstream.subscriptions.size, 1);
    });

    it('should not accumulate the emptied subscriptions that have an upstream part without an id', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      upstream.omitSubscriptionId = true;
      const first = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      await client.request('session.unsubscribe', {events: ['log.entryAdded']});
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        await client.subscribe(['log.entryAdded']);
        await client.request('session.unsubscribe', {events: ['log.entryAdded']});
      }

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'error');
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
      // nothing has been removed, so the request can be sent again as it was
      assert.ok(driver.bidiEventSubs['log.entryAdded']);
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should be retryable as submitted if the removal of a merged partner fails', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const local = subscriptionIdOf(await client.subscribe([CLOCK]));
      const merged = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      upstream.failUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [local, merged]})).type, 'error');
      upstream.failUnsubscribe = false;

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [local, merged]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should keep the id if the driver fails to remove the subscription, and report it', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      driver.failLocalUnsubscribe = true;
      const failed = await client.request('session.unsubscribe', {subscriptions: [id]});
      driver.failLocalUnsubscribe = false;

      assert.equal(failed.type, 'error');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should be retryable as submitted if the driver fails to remove only one of the ids', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe([CLOCK]));
      const second = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT]));
      // fails for the first id only
      const unsubscribe = driver.bidiUnsubscribe.bind(driver);
      driver.bidiUnsubscribe = async (events, contexts, subscriptions) => {
        if (subscriptions?.includes(first)) {
          throw new Error('try later');
        }
        return await unsubscribe(events, contexts, subscriptions);
      };
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first, second]})).type, 'error');
      driver.bidiUnsubscribe = unsubscribe;

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first, second]})).type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should not remove the upstream partner if another id of the request is unknown', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const merged = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      const response = await client.request('session.unsubscribe', {subscriptions: [merged, 'unknown']});

      assert.equal(response.type, 'error');
      assert.equal(upstream.subscriptions.size, 1);
      assert.ok(driver.bidiEventSubs['log.entryAdded']);
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [merged]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should be retryable as submitted with a browser id if the driver fails for the local one', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const browser = subscriptionIdOf(await client.subscribe([NETWORK]));
      const local = subscriptionIdOf(await client.subscribe([CLOCK]));
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [browser, local]})).type, 'error');
      driver.failLocalUnsubscribe = false;

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [browser, local]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
      // the id is not remembered once the request has succeeded
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [browser]})).type, 'error');
    });

    it('should remove a browser id together with a merged id whose partner is gone already', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const merged = subscriptionIdOf(await client.subscribe(['log.entryAdded']));
      const browser = subscriptionIdOf(await client.subscribe([NETWORK]));
      upstream.subscriptions.delete([...upstream.subscriptions.keys()][0]);
      const response = await client.request('session.unsubscribe', {subscriptions: [merged, browser]});

      assert.equal(response.type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should not let another batch use the retry state of a failed one', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const browser = subscriptionIdOf(await client.subscribe([NETWORK]));
      const first = subscriptionIdOf(await client.subscribe([CLOCK]));
      const second = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT]));
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first, browser]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      // the browser id is gone, which the other batch must find out for itself
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [second, browser]})).type, 'error');
      assert.deepEqual(Object.keys(driver.bidiEventSubs).sort(), [CLOCK, PLUGIN_EVENT].sort());

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first, browser]})).type, 'success');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [PLUGIN_EVENT]);
    });

    it('should bound pending ID batches without evicting their removed browser IDs', async function () {
      const {driver, upstream, connect} = await setup();
      const client = await connect();
      const owner = subscriptionIdOf(await client.subscribe([CLOCK]));
      const other = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT]));
      driver.failLocalUnsubscribe = true;
      const batches = [];
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        const subscriptions = [owner, subscriptionIdOf(await client.subscribe([NETWORK]))];
        batches.push(subscriptions);
        assert.equal((await client.request('session.unsubscribe', {subscriptions})).error, 'unknown error');
      }
      const subscriptions = [other, subscriptionIdOf(await client.subscribe([NETWORK]))];
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', {subscriptions})).error, 'invalid argument');
      assert.equal(upstream.frames.length, frames);
      driver.failLocalUnsubscribe = false;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: batches[0]})).type, 'success');
      assert.equal((await client.request('session.unsubscribe', {subscriptions})).type, 'success');
    });

    it('should let the upstream decide whether a browser ID can be removed on another connection', async function () {
      const {upstream, connect} = await setup();
      const first = await connect();
      const second = await connect();
      const browser = subscriptionIdOf(await first.subscribe([NETWORK]));
      assert.equal((await second.request('session.unsubscribe', {subscriptions: [browser]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should finish a pending ID batch after another removal completes one of its owners', async function () {
      const {driver, upstream, connect} = await setup();
      const client = await connect();
      const first = subscriptionIdOf(await client.subscribe([CLOCK]));
      const second = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT]));
      const browser = subscriptionIdOf(await client.subscribe([NETWORK]));
      const subscriptions = [first, second, browser];
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {subscriptions})).type, 'error');
      driver.failLocalUnsubscribe = false;
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [first]})).type, 'success');
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', {subscriptions})).type, 'success');
      assert.equal(upstream.frames.length, frames);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should answer both of two overlapping commands', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const local = subscriptionIdOf(await client.subscribe([CLOCK]));
      const browser = subscriptionIdOf(await client.subscribe([NETWORK]));
      let release!: () => void;
      upstream.holdUnsubscribe = new Promise<void>((resolve) => (release = resolve));
      const first = client.request('session.unsubscribe', {subscriptions: [local, browser]});
      await until(() => upstream.methods.includes('session.unsubscribe'));
      const second = client.request('session.unsubscribe', {subscriptions: [local]});
      release();

      assert.equal((await first).type, 'success');
      assert.equal((await second).type, 'error');
    });

    it('should reject a list of ids that is too long before it is deduplicated', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const id = subscriptionIdOf(await client.subscribe([CLOCK]));
      const response = await client.request('session.unsubscribe', {
        subscriptions: Array.from({length: 1001}, () => id),
      });

      assert.equal(response.error, 'invalid argument');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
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
        client.events.map((e) => e['test:channel']),
        ['b'],
      );
      assert.equal(JSON.parse(upstream.frames.at(-1) as string)['test:channel'], 'a');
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

    it('should release the quota of the driver for what is removed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const contexts = Array.from({length: 500}, (_, i) => `context-${i}`);
      assert.equal((await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts})).type, 'success');
      await client.request('session.unsubscribe', {events: [CLOCK], contexts});

      // 500 pairs are left, so 1 more fits
      assert.equal((await client.subscribe([CLOCK])).type, 'success');
      assert.deepEqual(Object.keys(driver.bidiEventSubs).sort(), [CLOCK, PLUGIN_EVENT].sort());
    });

    it('should charge the driver only for the pairs that are left', async function () {
      const {connect} = await setup();
      const client = await connect();
      const contexts = Array.from({length: 500}, (_, i) => `context-${i}`);
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts});
      await client.request('session.unsubscribe', {events: [CLOCK], contexts: contexts.slice(1)});

      // 501 pairs are left, so 1 more fits
      assert.equal((await client.subscribe([CLOCK])).type, 'success');
    });

    it('should be retryable if the driver cannot replace the subscription', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT]);
      driver.failLocalSubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK]})).type, 'error');
      driver.failLocalSubscribe = false;

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK]})).type, 'success');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [PLUGIN_EVENT]);
      driver.eventEmitter.emit('bidiEvent', {method: PLUGIN_EVENT, params: {}});
      assert.equal((await until(() => client.events[0])).method, PLUGIN_EVENT);
    });

    it('should be retryable if the driver cannot remove the last event', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK]})).type, 'error');
      driver.failLocalUnsubscribe = false;

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK]})).type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should send the upstream part again if the event has been subscribed again meanwhile', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, NETWORK]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe([NETWORK]);

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should not send the upstream part again after a subscription to other events', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, NETWORK]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe([PLUGIN_EVENT]);

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [PLUGIN_EVENT]);
    });

    it('should keep the other events of a subscription if the driver has no slot for the replacement', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: ['x', 'y']});
      for (let i = 1; i < MAX_SUBSCRIPTIONS; i++) {
        assert.equal((await client.subscribe([CLOCK])).type, 'success');
      }
      const response = await client.request('session.unsubscribe', {events: [CLOCK], contexts: ['x']});
      driver.eventEmitter.emit('bidiEvent', {method: PLUGIN_EVENT, context: 'x', params: {}});

      assert.equal(response.type, 'success');
      assert.equal((await until(() => client.events[0])).method, PLUGIN_EVENT);
    });

    it('should not take back the retry state if a queued subscription restores the event', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, NETWORK]);
      let fail!: () => void;
      driver.holdLocalUnsubscribe = new Promise<void>((_, reject) => (fail = () => reject(new Error('try later'))));
      client.sendRaw(JSON.stringify({id: 90, method: 'session.unsubscribe', params: {events: [CLOCK, NETWORK]}}));
      await until(() => upstream.subscriptions.size === 0);
      client.sendRaw(JSON.stringify({id: 91, method: 'session.subscribe', params: {events: [CLOCK, NETWORK]}}));
      await settle();
      fail();
      await until(() => client.messages.find((m) => m.id === 91));
      driver.holdLocalUnsubscribe = null;
      assert.equal(client.messages.find((m) => m.id === 90)?.type, 'error');

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should keep the retry state if a subscription that the server rejects follows', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, NETWORK]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      upstream.closeContext('gone');
      assert.equal((await client.subscribe([NETWORK], {contexts: ['gone']})).type, 'error');

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
    });

    it('should retry only the restored event and context pairs', async function () {
      const {upstream, driver, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const params = {events: [CLOCK, NETWORK, RESPONSE], contexts: ['x', 'y']};
      await client.requestOnChannel('session.subscribe', params, 'a');
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.requestOnChannel('session.unsubscribe', params, 'a')).type, 'error');
      driver.failLocalUnsubscribe = false;

      await client.requestOnChannel('session.subscribe', {events: [NETWORK], contexts: ['x', 'z']}, 'a');
      await client.requestOnChannel('session.subscribe', {events: [RESPONSE], contexts: ['y']}, 'b');
      const frames = upstream.frames.length;
      assert.equal((await client.requestOnChannel('session.unsubscribe', params, 'a')).type, 'success');
      assert.deepEqual(
        upstream.frames.slice(frames).map((frame) => JSON.parse(frame).params),
        [{events: [NETWORK], contexts: ['x']}],
      );
      assert.deepEqual(driver.bidiEventSubs, {});
      upstream.emit(NETWORK, {}, 'z');
      assert.equal((await until(() => client.events[0])).method, NETWORK);
    });

    for (const intervening of [[NETWORK], [PLUGIN_EVENT, NETWORK]]) {
      it(`should forget pairs removed by a later unsubscribe for ${intervening.join(', ')}`, async function () {
        const {driver, upstream, connect} = await setup();
        upstream.omitSubscriptionId = true;
        const client = await connect();
        const params = {events: [CLOCK, NETWORK], contexts: ['x', 'y']};
        await client.subscribe(params.events, {contexts: params.contexts});
        driver.failLocalUnsubscribe = true;
        assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
        driver.failLocalUnsubscribe = false;
        await client.subscribe(intervening, {contexts: params.contexts});
        const removed = await client.request('session.unsubscribe', {
          events: intervening,
          contexts: ['x'],
        });
        assert.equal(removed.type, 'success');

        const frames = upstream.frames.length;
        assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
        assert.deepEqual(
          upstream.frames.slice(frames).map((frame) => JSON.parse(frame).params),
          [{events: [NETWORK], contexts: ['y']}],
        );
        assert.equal(driver.bidiEventSubs[CLOCK], undefined);
      });
    }

    it('should retry an empty context list as a global removal', async function () {
      const {driver, upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const events = [CLOCK, NETWORK];
      await client.subscribe(events);
      await client.subscribe(events, {contexts: ['tab']});
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events, contexts: []})).type, 'error');
      assert.deepEqual(JSON.parse(upstream.frames.at(-1) as string).params.contexts, []);
      driver.failLocalUnsubscribe = false;
      await client.subscribe([NETWORK]);
      assert.equal((await client.request('session.unsubscribe', {events})).type, 'success');
      assert.deepEqual(driver.bidiEventSubs[CLOCK], ['tab']);
      upstream.emit(NETWORK, {}, 'tab');
      assert.equal((await until(() => client.events[0])).method, NETWORK);
      assert.equal(upstream.subscriptions.size, 1);
    });

    it('should bound pending name removals and preserve retries at capacity', async function () {
      const {driver, upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      await client.subscribe([CLOCK], {contexts: ['x']});
      const params = (i: number) => ({events: [CLOCK, NETWORK], contexts: ['x', String(i)]});
      driver.failLocalUnsubscribe = true;
      for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
        await client.subscribe([NETWORK], {contexts: params(i).contexts});
        assert.equal((await client.request('session.unsubscribe', params(i))).error, 'unknown error');
      }
      const extra = params(MAX_SUBSCRIPTIONS);
      await client.subscribe([NETWORK], {contexts: extra.contexts});
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', extra)).error, 'invalid argument');
      assert.equal(upstream.frames.length, frames);
      driver.failLocalUnsubscribe = false;
      assert.equal((await client.request('session.unsubscribe', params(0))).type, 'success');
      await client.subscribe([NETWORK], {contexts: extra.contexts});
      assert.equal((await client.request('session.unsubscribe', extra)).type, 'success');
    });

    it('should recheck later retry groups after an intervening browser removal', async function () {
      const {driver, upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const params = {events: [CLOCK, NETWORK, RESPONSE], contexts: ['x', 'y']};
      await client.subscribe(params.events, {contexts: params.contexts});
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe([NETWORK], {contexts: ['x']});
      await client.subscribe([RESPONSE], {contexts: ['y']});
      const first = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const execute = BidiUpstreamChannel.prototype.execute;
      const stub = sinon.stub(BidiUpstreamChannel.prototype, 'execute').callsFake(async function (
        this: BidiUpstreamChannel,
        ...args: Parameters<typeof execute>
      ) {
        const result = await execute.call(this, ...args);
        first.resolve();
        await resume.promise;
        return result;
      });
      try {
        const retry = client.request('session.unsubscribe', params);
        await first.promise;
        assert.equal(
          (await client.request('session.unsubscribe', {events: [RESPONSE], contexts: ['y']})).type,
          'success',
        );
        resume.resolve();
        assert.equal((await retry).type, 'success');
        assert.deepEqual(driver.bidiEventSubs, {});
      } finally {
        resume.resolve();
        stub.restore();
      }
    });

    it('should remove the completion subscription after the module subscription is removed by ID', async function () {
      const {driver, upstream, connect} = await setup();
      const client = await connect();
      const params = {events: [CLOCK, 'network']};
      await client.subscribe(params.events);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      driver.failLocalUnsubscribe = false;

      const moduleId = subscriptionIdOf(await client.subscribe(['network']));
      assert.equal((await client.request('session.unsubscribe', {events: [NETWORK]})).type, 'success');
      upstream.failUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      upstream.failUnsubscribe = false;

      assert.equal((await client.request('session.unsubscribe', {subscriptions: [moduleId]})).type, 'success');
      assert.deepEqual([...upstream.subscriptions.values()], [[NETWORK]]);
      assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should complete a partially removed module before retrying', async function () {
      const {driver, upstream, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const params = {events: [CLOCK, 'network']};
      await client.subscribe(params.events);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe(['network']);
      assert.equal((await client.request('session.unsubscribe', {events: [NETWORK]})).type, 'success');
      assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    for (const keepOverlap of [false, true]) {
      it(`should account for an ID removal on retry (overlap: ${keepOverlap})`, async function () {
        const {driver, upstream, connect} = await setup();
        const client = await connect();
        const params = {events: [CLOCK, NETWORK]};
        await client.subscribe(params.events);
        driver.failLocalUnsubscribe = true;
        assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
        driver.failLocalUnsubscribe = false;
        const id = subscriptionIdOf(await client.subscribe([NETWORK]));
        if (keepOverlap) {
          await client.subscribe([NETWORK]);
        }
        assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
        assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
        assert.equal(upstream.subscriptions.size, 0);
        assert.deepEqual(driver.bidiEventSubs, {});
      });
    }

    it('should account for the legacy upstream removal of a mixed subscription by ID', async function () {
      const {upstream, driver, connect} = await setup();
      upstream.omitSubscriptionId = true;
      const client = await connect();
      const params = {events: [CLOCK, NETWORK]};
      await client.subscribe(params.events);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      driver.failLocalUnsubscribe = false;
      const id = subscriptionIdOf(await client.subscribe([PLUGIN_EVENT, NETWORK]));
      assert.equal((await client.request('session.unsubscribe', {subscriptions: [id]})).type, 'success');
      assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should leave global browser subscriptions alone on a scoped mixed removal with IDs', async function () {
      const {driver, upstream, connect} = await setup();
      const client = await connect();
      await client.subscribe([NETWORK]);
      const params = {events: [CLOCK, NETWORK], contexts: ['x']};
      await client.subscribe(params.events, {contexts: params.contexts});
      const frames = upstream.frames.length;
      assert.equal((await client.request('session.unsubscribe', params)).error, 'invalid argument');
      assert.equal(upstream.frames.length, frames);
      assert.ok(driver.bidiEventSubs[CLOCK]);
      assert.equal((await client.request('session.unsubscribe', {...params, events: [NETWORK]})).type, 'success');
    });

    it('should remove a global mixed subscription by name with an empty contexts list', async function () {
      const {upstream, connect} = await setup();
      const client = await connect();
      const events = [CLOCK, NETWORK];
      const scoped = subscriptionIdOf(await client.subscribe([NETWORK], {contexts: ['x']}));
      await client.subscribe(events);

      assert.equal((await client.request('session.unsubscribe', {events, contexts: []})).type, 'success');
      assert.deepEqual([...upstream.subscriptions.keys()], [scoped]);
    });

    it('should retry just the restored member of a removed module', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      const params = {events: [CLOCK, 'network']};
      await client.subscribe(params.events);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', params)).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe([NETWORK]);
      assert.equal((await client.request('session.unsubscribe', params)).type, 'success');
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should resend only the upstream events that have been subscribed again', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      const cdp = 'goog:cdp.Network.requestWillBeSent';
      await client.subscribe([CLOCK, NETWORK, cdp]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK, cdp]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      await client.subscribe([NETWORK]);

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK, cdp]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should keep the scope of user contexts when the subscription is renewed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT], {userContexts: ['user']});
      await client.request('session.unsubscribe', {events: [CLOCK]});

      assert.deepEqual(driver.subscribeArgs.at(-1), [[PLUGIN_EVENT], undefined, ['user']]);
    });

    it('should keep the local subscriptions if upstream rejects the request', async function () {
      const {emitClock, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK]);
      const response = await client.request('session.unsubscribe', {events: [CLOCK, 'network.notAnEvent']});
      emitClock();

      assert.equal(response.type, 'error');
      assert.equal((await until(() => client.events[0])).method, CLOCK);
    });

    it('should not send the upstream part again if the local part has failed and the request is repeated', async function () {
      const {upstream, driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, NETWORK]);
      driver.failLocalUnsubscribe = true;
      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'error');
      driver.failLocalUnsubscribe = false;
      assert.equal(upstream.subscriptions.size, 0);

      assert.equal((await client.request('session.unsubscribe', {events: [CLOCK, NETWORK]})).type, 'success');
      assert.equal(upstream.subscriptions.size, 0);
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
        client.events.filter((e) => e['test:channel'] === 'b').map((e) => e.method),
        [CLOCK, 'appium:clock.other'],
      );
    });

    it('should keep test:channel on the upstream command, the responses and the events', async function () {
      const {upstream, emitClock, connect} = await setup();
      const client = await connect();
      const response = await client.requestOnChannel('session.subscribe', {events: ['log.entryAdded', CLOCK]}, CHANNEL);
      emitClock();
      await until(() => client.events[0]);

      assert.equal(JSON.parse(upstream.frames[0])['test:channel'], CHANNEL);
      assert.equal(response['test:channel'], CHANNEL);
      assert.equal(client.events[0]['test:channel'], CHANNEL);
      const unsubscribed = await client.requestOnChannel(
        'session.unsubscribe',
        {subscriptions: [subscriptionIdOf(response)]},
        CHANNEL,
      );
      assert.equal(unsubscribed['test:channel'], CHANNEL);
    });

    it('should deliver an event once per channel of the matching subscriptions', async function () {
      const {emitClock, connect} = await setup();
      const client = await connect();
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'a');
      await client.requestOnChannel('session.subscribe', {events: [CLOCK]}, 'b');
      await client.subscribe([CLOCK]);
      emitClock();
      await until(() => client.events.length >= 3);

      assert.deepEqual(new Set(client.events.map((e) => e['test:channel'])), new Set(['a', 'b', undefined]));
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

    it('should remove a subscription whose rollback has failed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      driver.failLocalUnsubscribe = true;
      const response = await client.subscribe([CLOCK, 'network.unknown']);
      driver.failLocalUnsubscribe = false;
      assert.equal(response.type, 'error');
      assert.deepEqual(Object.keys(driver.bidiEventSubs), [CLOCK]);
      client.ws.close();

      await until(() => !Object.keys(driver.bidiEventSubs).length);
    });

    it('should remove a replacement that was completed after the connection had closed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT]);
      let release!: () => void;
      driver.holdLocalSubscribe = new Promise<void>((resolve) => (release = resolve));
      client.sendRaw(JSON.stringify({id: 99, method: 'session.unsubscribe', params: {events: [CLOCK]}}));
      // the old subscription is removed, the new one is waiting
      await until(() => !Object.keys(driver.bidiEventSubs).length);
      client.ws.close();
      await settle();
      release();

      await settle();
      assert.deepEqual(driver.bidiEventSubs, {});
    });

    it('should remove a replacement that fails after the connection had closed', async function () {
      const {driver, connect} = await setup();
      const client = await connect();
      await client.subscribe([CLOCK, PLUGIN_EVENT], {contexts: ['x', 'y']});
      let release!: () => void;
      driver.holdLocalSubscribe = new Promise<void>((resolve) => (release = resolve));
      client.sendRaw(
        JSON.stringify({id: 99, method: 'session.unsubscribe', params: {events: [CLOCK], contexts: ['x']}}),
      );
      await until(() => !Object.keys(driver.bidiEventSubs).length);
      client.ws.close();
      await settle();
      // the first group is being made, the others fail
      driver.failLocalSubscribeFrom = driver.localSubscribes + 1;
      release();

      await settle();
      assert.deepEqual(driver.bidiEventSubs, {});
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

    for (const closeSession of [false, true]) {
      it(`should skip queued subscriptions after closing the ${closeSession ? 'session' : 'socket'}`, async function () {
        const {appium, upstream, driver, connect} = await setup();
        const client = await connect();
        const gate = Promise.withResolvers<void>();
        driver.holdLocalSubscribe = gate.promise;
        for (const id of [91, 92]) {
          client.sendRaw(JSON.stringify({id, method: 'session.subscribe', params: {events: [CLOCK]}}));
        }
        // The passthrough frame confirms the two preceding frames reached Appium.
        await client.request('session.status');
        assert.equal(driver.localSubscribes, 1);
        if (closeSession) {
          cleanupBidiSockets.call(appium as unknown as AppiumDriver, SESSION_ID);
        } else {
          client.ws.close();
        }
        await until(() => client.ws.readyState === WebSocket.CLOSED);
        await settle();
        gate.resolve();
        await settle();
        assert.equal(driver.localSubscribes, 1);
        assert.deepEqual(driver.bidiEventSubs, {});
        assert.deepEqual(upstream.methods, ['session.status']);
      });
    }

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
