import type {ExtensionCore} from '@appium/base-driver';
import {util} from '@appium/support';
import type {BiDiEvent} from '@appium/types';
import {WebSocket} from 'ws';

import {BIDI_EVENT_NAME} from '../constants.js';
import {capitalize} from '../utils/index.js';
import {MAX_LOGGED_DATA_LENGTH, type SendData} from './common.js';
import {
  type BiDiConnectionGuard,
  BiDiDeliveryGate,
  type BiDiEmitRecord,
  serializeBiDiEvent,
  trackBiDiEvent,
} from './flow-control.js';
import type {ForwardedSubscriptions} from './forwarded-subscriptions.js';

type EventSource = Pick<ExtensionCore, 'bidiEventSubs' | 'eventEmitter' | 'log'>;
type SourceKind = 'driver' | 'plugin';
interface Registration {
  emitter: ExtensionCore['eventEmitter'];
  listener: (event: BiDiEvent) => Promise<void>;
  gate: BiDiDeliveryGate;
}

// how many events of a method each driver has delivered, for the statistics in the log
const EVENT_COUNTS: WeakMap<object, Record<string, number>> = new WeakMap();

/** @returns The number of the delivered events by method, shared by all the connections of the driver */
export function eventCountsOf(driver: object): Record<string, number> {
  let counts = EVENT_COUNTS.get(driver);
  if (!counts) {
    counts = {};
    EVENT_COUNTS.set(driver, counts);
  }
  return counts;
}

/** What the delivery of the events of a connection works with */
export interface EventDeliveryOptions {
  ws: WebSocket;
  driver: EventSource;
  plugins: ExtensionCore[];
  send: SendData;
  guard: BiDiConnectionGuard;
  /** Set for a forwarded connection, which gets only the events that it has subscribed to */
  subscriptions: ForwardedSubscriptions | null;
  /** Called once, when the delivery has been stopped */
  onDispose?: () => void;
}

/**
 * Deliver the events of a driver and its plugins to the client of a connection,
 * as far as the client is subscribed to them
 *
 * @returns The function that stops the delivery and releases the resources of the connection
 */
export function startEventDelivery(options: EventDeliveryOptions): () => void {
  return new EventDelivery(options).start();
}

class EventDelivery {
  private readonly registrations: Registration[] = [];
  private disposed = false;
  private readonly counts: Record<string, number>;

  constructor(private readonly options: EventDeliveryOptions) {
    this.counts = eventCountsOf(options.driver);
  }

  /** Starts the event delivery and returns a function that stops it and releases its resources */
  start(): () => void {
    const {ws, driver, plugins} = this.options;
    this.listenTo('driver', driver as ExtensionCore);
    for (const plugin of plugins) {
      // some old plugins might not have the eventEmitter property
      if (plugin.eventEmitter) {
        this.listenTo('plugin', plugin);
      }
    }
    const dispose = () => this.dispose();
    ws.once('close', dispose);
    return dispose;
  }

  private dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const {emitter, listener, gate} of this.registrations.splice(0)) {
      emitter.removeListener(BIDI_EVENT_NAME, listener);
      gate.release();
    }
    this.options.guard.dispose();
    this.options.onDispose?.();
  }

  private listenTo(kind: SourceKind, source: ExtensionCore): void {
    const gate = new BiDiDeliveryGate(this.options.guard, source.eventEmitter, source.log);
    const listener = async (event: BiDiEvent) => await this.onEvent(kind, source, gate, event);
    source.eventEmitter.on(BIDI_EVENT_NAME, listener);
    this.registrations.push({emitter: source.eventEmitter, listener, gate});
  }

  private async onEvent(
    kind: SourceKind,
    source: ExtensionCore,
    gate: BiDiDeliveryGate,
    event: BiDiEvent,
  ): Promise<void> {
    const {ws, guard} = this.options;
    const emitRecord = trackBiDiEvent(event, gate);
    // if the driver didn't specify a context, use the empty context
    const {method, params = {}} = event;
    const context = event.context || '';
    if (!method || !params) {
      this.warnMalformed(kind, source, {context, method, params});
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) {
      // a closed or closing websocket gets no more events, and its listeners are removed to avoid leaks
      if (ws.readyState > WebSocket.OPEN) {
        this.dispose();
      }
      return;
    }

    const channels = this.channelsOf(method, context);
    if (!channels.length) {
      // other contexts of the method may still be subscribed
      if (!this.isStillWanted(method)) {
        gate.forget(method);
      }
      return;
    }
    if (!guard.checkBuffer() || !gate.admit(method, event.delivery)) {
      return;
    }
    this.logFirstEvent(source, method, context, params);
    await this.write(emitRecord, {type: 'event', context, method, params}, channels);
  }

  /**
   * @returns The channels to write the event to: `undefined` stands for the default one, an empty
   * list means that the client is not subscribed to the event
   */
  private channelsOf(method: string, context: string): (string | undefined)[] {
    const {driver, subscriptions} = this.options;
    const isSubscribed = namesOf(method).some((name) => {
      const contexts = driver.bidiEventSubs[name];
      return Array.isArray(contexts) && (contexts.includes('') || contexts.includes(context));
    });
    if (!isSubscribed) {
      return [];
    }
    // the store of the driver is shared by all the connections of the session
    return subscriptions ? subscriptions.channelsOf(method, context) : [undefined];
  }

  private isStillWanted(method: string): boolean {
    const {driver, subscriptions} = this.options;
    return subscriptions
      ? subscriptions.hasSubscription(method)
      : namesOf(method).some((name) => (driver.bidiEventSubs[name]?.length ?? 0) > 0);
  }

  private logFirstEvent(source: ExtensionCore, method: string, context: string, params: object): void {
    if (method in this.counts) {
      ++this.counts[method];
      return;
    }
    // must be set before logging: the log line may synchronously come back here as another event
    // of the same method (e.g. drivers forward server logs as log.entryAdded with get_server_logs)
    this.counts[method] = 1;
    source.log?.debug(
      // some old plugins might not have the `log` property
      `<-- BIDI EVENT ${method} (context: '${context}', ` +
        `params: ${util.truncateString(JSON.stringify(params), {length: MAX_LOGGED_DATA_LENGTH})}). ` +
        `All further similar events won't be logged.`,
    );
  }

  private warnMalformed(kind: SourceKind, source: ExtensionCore, event: object): void {
    source.log?.warn(
      // some old plugins might not have the `log` property
      `${capitalize(kind)} emitted a bidi event that was malformed. Require method and params keys ` +
        `(with optional context). But instead received: ${util.truncateString(JSON.stringify(event), {
          length: MAX_LOGGED_DATA_LENGTH,
        })}`,
    );
  }

  private async write(
    emitRecord: BiDiEmitRecord,
    event: {type: string; context: string; method: string; params: object},
    channels: (string | undefined)[],
  ): Promise<void> {
    const {send, subscriptions} = this.options;
    // all the writes are queued before any is awaited, so that the events keep their order on every channel
    await Promise.all(
      channels.map((channel) =>
        send(
          // the default form is serialized once for all the connections
          channel === undefined || !subscriptions
            ? serializeBiDiEvent(emitRecord, event)
            : Buffer.from(JSON.stringify(subscriptions.tag(event, channel))),
          {binary: false},
        ),
      ),
    );
  }
}

// an event is subscribed to by its own name or by the name of its module
function namesOf(method: string): [string, string] {
  return [method, method.split('.')[0]];
}
