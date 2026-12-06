import type {IncomingMessage} from 'node:http';
import os from 'node:os';
import {promisify} from 'node:util';

import type {ExtensionCore} from '@appium/base-driver';
import {errors, runWithCommandTimeout} from '@appium/base-driver';
import {fetchInterfaces, isBroadcastIp, V4_BROADCAST_IP} from '@appium/http-server';
import {net, util} from '@appium/support';
import type {
  BiDiResultData,
  ErrorBiDiCommandResponse,
  ExternalDriver,
  Plugin,
  StringRecord,
  SuccessBiDiCommandResponse,
} from '@appium/types';
import {WebSocket} from 'ws';

import {BIDI_BASE_PATH} from '../constants.js';
import {MAX_LOGGED_DATA_LENGTH, type SendData} from './common.js';
import {eventCountsOf, startEventDelivery} from './event-delivery.js';
import {BiDiConnectionGuard, resolveFlowOptions} from './flow-control.js';
import {ForwardedSubscriptions} from './forwarded-subscriptions.js';
import {BidiUpstreamChannel, channelKeyOf} from './upstream.js';

type ExtensionPlugin = Plugin & ExtensionCore;
/** What the BiDi handlers need from the umbrella driver (`AppiumDriver`), which provides it. */
export interface BidiHost extends ExtensionCore {
  readonly args: Parameters<typeof resolveFlowOptions>[0];
  readonly sessions: Record<string, ExternalDriver>;
  readonly bidiSockets: Record<string, WebSocket[]>;
  readonly bidiProxyClients: Record<string, WebSocket>;
  pluginsForSession(sessionId?: string | null): Plugin[];
  onBidiMessage: typeof onBidiMessage;
}
type AnyDriver = ExternalDriver | BidiHost;
type LogSocketError = (err: Error) => void;
interface InitBiDiSocketResult {
  driver: AnyDriver;
  plugins: ExtensionPlugin[];
  proxyClient: WebSocket | null;
  send: SendData;
  sendToProxy: SendData | null;
  logSocketErr: LogSocketError;
}
/** What the handlers of a client connection work with */
interface BidiConnection {
  ws: WebSocket;
  // the connection to the upstream server, if the connection is forwarded
  proxyClient: WebSocket | null;
  upstream: BidiUpstreamChannel | null;
  send: SendData;
  driver: AnyDriver;
  plugins: ExtensionPlugin[];
  logSocketErr: LogSocketError;
}

const {WebSocketCloseCode, MIN_APPLICATION_CLOSE_CODE, MAX_APPLICATION_CLOSE_CODE} = net;
const RESERVED_CLOSE_CODES: readonly number[] = [
  WebSocketCloseCode.RESERVED,
  WebSocketCloseCode.NO_STATUS_RECEIVED,
  WebSocketCloseCode.ABNORMAL_CLOSURE,
];
const BIDI_CONNECTION_CLEANUPS: WeakMap<WebSocket, () => void> = new WeakMap();
// the session removes all its subscriptions itself, so these connections need no cleanup of their own
const SESSION_CLOSED_SOCKETS: WeakSet<WebSocket> = new WeakSet();

/**
 * Clients cannot use broadcast addresses, like 0.0.0.0 or ::
 * to create connections. Thus we prefer a hostname if such
 * address is provided or the actual address of a non-local interface,
 * in case the host only has one such interface.
 *
 * @param address The address the server listens on
 * @returns The host name or address clients should use to connect
 */
export function determineBiDiHost(address: string): string {
  if (!isBroadcastIp(address)) {
    return address;
  }

  const nonLocalInterfaces = fetchInterfaces(address === V4_BROADCAST_IP ? 4 : 6).filter((iface) => !iface.internal);
  return nonLocalInterfaces.length === 1 ? nonLocalInterfaces[0].address : os.hostname();
}

/**
 * Initialize a new bidi connection and set up handlers
 * @param ws The websocket connection object
 * @param req The connection pathname, which might include the session id
 */
export function onBidiConnection(this: BidiHost, ws: WebSocket, req: IncomingMessage): void {
  try {
    const {
      driver,
      plugins,
      proxyClient,
      send: unguardedSend,
      sendToProxy,
      logSocketErr,
    } = initBidiSocket(this, ws, req);

    const guard = new BiDiConnectionGuard(ws, resolveFlowOptions(this.args), driver.log);
    // every write to the client (responses, events, proxied messages) is subject to the buffer limits
    const send = guardSend(unguardedSend, guard);

    const upstream =
      proxyClient && sendToProxy
        ? new BidiUpstreamChannel(proxyClient, sendToProxy, send, driver as ExternalDriver, channelKeyOf(driver))
        : null;
    const subscriptions = initBidiSocketHandlers(this, {
      ws,
      proxyClient,
      upstream,
      send,
      driver,
      plugins,
      logSocketErr,
    });
    if (proxyClient) {
      initBidiProxyHandlers(proxyClient, ws, driver.log);
    }
    const dispose = startEventDelivery({
      ws,
      driver,
      plugins,
      send,
      guard,
      subscriptions,
      onDispose: () => BIDI_CONNECTION_CLEANUPS.delete(ws),
    });
    BIDI_CONNECTION_CLEANUPS.set(ws, dispose);
  } catch (err) {
    this.log.error(err);
    try {
      ws.close();
    } catch {}
  }
}

/**
 * Execute a BiDi command received from a client and build the response message
 *
 * @param data The raw command message
 * @param driver The driver that handles the command
 * @param plugins The plugins that may wrap the command
 * @returns The success or the error response, never throws
 */
export async function onBidiMessage(
  this: BidiHost,
  data: Buffer,
  driver: AnyDriver,
  plugins: ExtensionPlugin[],
): Promise<SuccessBiDiCommandResponse | ErrorBiDiCommandResponse> {
  let resMessage: SuccessBiDiCommandResponse | ErrorBiDiCommandResponse;
  let id: number = 0;
  const driverLog = driver.log;
  const dataTruncated = util.truncateString(data.toString(), {length: MAX_LOGGED_DATA_LENGTH});
  try {
    let method: string;
    let params: StringRecord;
    try {
      ({id, method, params} = JSON.parse(data.toString('utf8')));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new errors.InvalidArgumentError(`Could not parse Bidi command '${dataTruncated}': ${message}`);
    }
    driverLog.info(`--> BIDI message #${id}`);
    if (!method) {
      throw new errors.InvalidArgumentError(`Missing method for BiDi operation in '${dataTruncated}'`);
    }
    if (!params) {
      throw new errors.InvalidArgumentError(`Missing params for BiDi operation in '${dataTruncated}`);
    }
    const executeWrappedCommand = wrapCommandWithPlugins(driver as ExtensionCore, plugins, method, params);
    const result =
      driver === this
        ? await executeWrappedCommand()
        : await runWithCommandTimeout(driver as ExternalDriver, executeWrappedCommand);
    resMessage = {
      id,
      type: 'success',
      result,
    };
  } catch (err) {
    if (
      err !== null &&
      typeof err === 'object' &&
      'bidiErrObject' in err &&
      typeof (err as {bidiErrObject: unknown}).bidiErrObject === 'function'
    ) {
      resMessage = (err as {bidiErrObject: (msgId: number) => ErrorBiDiCommandResponse}).bidiErrObject(id);
    } else {
      resMessage = {
        id,
        type: 'error',
        error: errors.UnknownError.error(),
        message: err instanceof Error ? err.message : String(err),
        stacktrace: err instanceof Error ? err.stack : undefined,
      };
    }
  }
  driverLog.info(`<-- BIDI message #${id}`);
  return resMessage;
}

/**
 * Log a bidi server error
 * @param err The error reported by the WebSocket server
 */
export function onBidiServerError(this: BidiHost, err: Error): void {
  this.log.warn(`Error from bidi websocket server: ${err}`);
}

/**
 * Clean up any bidi sockets associated with session
 *
 * @param sessionId The id of the session that has ended
 */
export function cleanupBidiSockets(this: BidiHost, sessionId: string): void {
  if (!this.bidiSockets[sessionId]) {
    return;
  }
  try {
    this.log.debug(`Closing bidi socket(s) associated with session ${sessionId}`);
    for (const ws of this.bidiSockets[sessionId]) {
      SESSION_CLOSED_SOCKETS.add(ws);
      BIDI_CONNECTION_CLEANUPS.get(ws)?.();
      ws.close(WebSocketCloseCode.GOING_AWAY);
    }
  } catch {}
  delete this.bidiSockets[sessionId];

  const proxyClient = this.bidiProxyClients[sessionId];
  if (!proxyClient) {
    return;
  }
  this.log.debug(`Also closing proxy connection to upstream bidi server`);
  try {
    // normal closure seems correct when Appium is acting as the client
    proxyClient.close(WebSocketCloseCode.NORMAL_CLOSURE);
  } catch {}
  delete this.bidiProxyClients[sessionId];
}

function wrapCommandWithPlugins(
  driver: ExtensionCore,
  plugins: ExtensionCore[],
  method: string,
  params: StringRecord,
): () => Promise<BiDiResultData> {
  const [moduleName, methodName] = method.split('.');
  let next = async () => await driver.executeBidiCommand(method, params);
  for (const plugin of plugins.filter((p) => p.doesBidiCommandExist(moduleName, methodName))) {
    next = (
      (_next) => async () =>
        await plugin.executeBidiCommand(method, params, _next, driver)
    )(next);
  }
  return next;
}

// #region Private functions

/**
 * Initialize a new bidi connection
 * @param host The umbrella driver
 * @param ws The websocket connection object
 * @param req The connection pathname, which might include the session id
 */
function initBidiSocket(host: BidiHost, ws: WebSocket, req: IncomingMessage): InitBiDiSocketResult {
  const pathname = req.url;
  if (!pathname) {
    throw new Error('Invalid connection request: pathname missing from request');
  }
  const sessionId = parseSessionId(pathname);

  // Let's figure out which driver is going to handle this socket connection. It's either going
  // to be a driver matching a session id appended to the bidi base path, or this umbrella driver
  // (if no session id is included in the bidi connection request)
  let driver: AnyDriver;
  let proxyClient: WebSocket | null = null;
  const plugins: ExtensionPlugin[] = [];
  if (sessionId) {
    // If we found a session id, see if it matches an active session
    driver = host.sessions[sessionId];
    if (!driver) {
      // The session ID sent in doesn't match an active session; just ignore this socket
      // connection in that case
      throw new Error(
        `Got bidi connection request for session with id ${sessionId} which is closed ` +
          `or does not exist. Closing the socket connection.`,
      );
    }
    host.log.info(`Bidi websocket connection made for session ${sessionId}`);
    // store this socket connection for later removal on session deletion. theoretically there
    // can be multiple sockets per session
    (host.bidiSockets[sessionId] ??= []).push(ws);
    proxyClient = connectToProxy(host, driver, sessionId);
    plugins.push(...(host.pluginsForSession(sessionId) as ExtensionPlugin[]));
  } else {
    host.log.info('Bidi websocket connection made to main server');
    // no need to store the socket connection if it's to the main server since it will just
    // stay open as long as the server itself is and will close when the server closes.
    driver = host;
    plugins.push(...(host.pluginsForSession() as ExtensionPlugin[]));
  }

  const logSocketErr: LogSocketError = (err: Error) => {
    driver.log.warn(err.message);
  };
  return {
    driver,
    plugins,
    proxyClient,
    send: createSender(ws, logSocketErr),
    // a conditional send method for proxying messages from the client to an upstream
    // bidi socket server (e.g. on a browser)
    sendToProxy: proxyClient ? createSender(proxyClient, logSocketErr) : null,
    logSocketErr,
  };
}

/** @returns The id of the session that the connection is made to, or null for the main server */
function parseSessionId(pathname: string): string | null {
  const sessionMatch = new RegExp(`${BIDI_BASE_PATH}/([^/]+)$`).exec(pathname);
  if (sessionMatch) {
    return sessionMatch[1];
  }
  if (new RegExp(`${BIDI_BASE_PATH}/?$`).test(pathname)) {
    return null;
  }
  throw new Error(
    `Got websocket connection for path ${pathname} but didn't know what to do with it. ` +
      `Ignoring and will close the connection`,
  );
}

/** @returns The connection to the upstream server if the driver wants its BiDi connections proxied */
function connectToProxy(host: BidiHost, driver: ExternalDriver, sessionId: string): WebSocket | null {
  const bidiProxyUrl = driver.bidiProxyUrl;
  if (!bidiProxyUrl) {
    return null;
  }
  const driverName = driver.constructor.name;
  try {
    new URL(bidiProxyUrl);
  } catch (e) {
    throw new Error(
      `Got request for ${driverName} to proxy bidi connections to upstream socket with ` +
        `url ${bidiProxyUrl}, but this was not a valid url`,
      {cause: e},
    );
  }
  host.log.info(
    `Bidi connection for ${driverName} will be proxied to ${bidiProxyUrl}. ` +
      `Plugins will only handle the events and the subscriptions of Appium itself`,
  );
  const proxyClient = new WebSocket(bidiProxyUrl);
  host.bidiProxyClients[sessionId] = proxyClient;
  return proxyClient;
}

/**
 * Wrap the `send` method of a web socket for two reasons:
 * 1. Make it async-await friendly
 * 2. Do some logging if there's a send error
 */
function createSender(socket: WebSocket, logSocketErr: LogSocketError): SendData {
  const socketSend = promisify(socket.send.bind(socket)) as SendData;
  return async (data, options) => {
    try {
      // no yielding for an open socket: the buffer checks of the caller must see this write
      if (socket.readyState !== WebSocket.OPEN) {
        await assertIsOpen(socket);
      }
      await socketSend(data, options);
    } catch (err) {
      logSocketErr(err instanceof Error ? err : new Error(String(err)));
    }
  };
}

/**
 * Set up handlers on upstream bidi socket we are proxying to/from
 *
 * @param proxyClient - the websocket connection to/from the upstream socket
 * @param ws - the websocket connection to/from the client
 * @param driverLog - the logger of the driver
 */
function initBidiProxyHandlers(proxyClient: WebSocket, ws: WebSocket, driverLog: AnyDriver['log']): void {
  // If the upstream socket server closes the connection, should close the connection to the
  // client as well
  proxyClient.on('close', (code, reason) => {
    driverLog.debug(
      `Upstream bidi socket closed connection (code ${code}, reason: '${reason?.toString()}'). ` +
        `Closing proxy connection to client`,
    );
    const closeCode = toSendableCloseCode(code);
    if (closeCode !== code) {
      driverLog.warn(
        `Received code ${code} from upstream socket, but this is not a valid ` +
          `websocket code. Rewriting to ${closeCode} for ws compatibility`,
      );
    }
    ws.close(closeCode, reason);
  });

  proxyClient.on('error', (err) => {
    driverLog.warn(`Got error on upstream bidi socket connection: ${err.message}`);
  });
}

/**
 * Set up handlers on the bidi socket connection to the client
 *
 * @param host - the umbrella driver
 * @param connection - the connection to set up
 * @returns The subscriptions of the connection, if it is forwarded
 */
function initBidiSocketHandlers(host: BidiHost, connection: BidiConnection): ForwardedSubscriptions | null {
  const {ws, upstream, send, driver, plugins, logSocketErr} = connection;
  const subscriptions = upstream
    ? new ForwardedSubscriptions(
        upstream,
        (command) => host.onBidiMessage(Buffer.from(JSON.stringify(command)), driver, plugins),
        send,
        () => [driver as ExtensionCore, ...plugins],
        driver.log,
      )
    : null;
  // Can't do much with random errors on the connection other than log them
  ws.on('error', logSocketErr);
  ws.on('open', () => {
    driver.log.info('BiDi websocket connection is now open');
  });
  ws.on('message', async (data: Buffer) => {
    try {
      await handleClientMessage(host, connection, subscriptions, data);
    } catch (err) {
      logSocketErr(err instanceof Error ? err : new Error(String(err)));
    }
  });
  ws.on('close', (code, reason) => handleClientClose(connection, subscriptions, code, reason));
  return subscriptions;
}

async function handleClientMessage(
  host: BidiHost,
  {upstream, send, driver, plugins}: BidiConnection,
  subscriptions: ForwardedSubscriptions | null,
  data: Buffer,
): Promise<void> {
  if (!upstream || !subscriptions) {
    await send(JSON.stringify(await host.onBidiMessage(data, driver, plugins)));
    return;
  }
  // Only the subscriptions to the events of Appium itself are handled here, the rest goes upstream as is
  const handle = subscriptions.plan(data);
  if (handle) {
    await runWithCommandTimeout(driver as ExternalDriver, handle);
  } else {
    await upstream.forward(data, subscriptions.observe(data));
  }
}

function handleClientClose(
  {ws, proxyClient, upstream, driver}: BidiConnection,
  subscriptions: ForwardedSubscriptions | null,
  code: number,
  reason: Buffer,
): void {
  upstream?.releaseClientCommands();
  if (subscriptions && !SESSION_CLOSED_SOCKETS.has(ws)) {
    void subscriptions.dispose();
  }
  // Not sure if we need to do anything here if the client closes the websocket connection.
  // Probably if a session was started via the socket, and the socket closes, we should end the
  // associated session to free up resources. But otherwise, for sockets attached to existing
  // sessions, doing nothing is probably right.
  driver.log.debug(`BiDi socket connection closed (code ${code}, reason: '${reason?.toString()}')`);

  // If we're proxying, might as well close the upstream connection and clean it up
  if (proxyClient) {
    driver.log.debug('Also closing BiDi proxy socket connection');
    proxyClient.close(toSendableCloseCode(code), reason);
  }

  const eventCounts = eventCountsOf(driver);
  if (!util.isEmpty(eventCounts)) {
    driver.log.debug(`BiDi events statistics: ${JSON.stringify(eventCounts, null, 2)}`);
  }
}

/**
 * Verifies the send buffer limits right before and right after every write. The latter is needed
 * because a write that crosses the limit must arm the watchdog, and a stalled client never completes it.
 */
function guardSend(send: SendData, guard: BiDiConnectionGuard): SendData {
  return async (data, options) => {
    if (!guard.checkBuffer()) {
      return;
    }
    const sent = send(data, options);
    guard.checkBuffer();
    await sent;
  };
}

async function assertIsOpen(ws: WebSocket, timeoutMs: number = 5000): Promise<WebSocket> {
  if (ws.readyState === ws.OPEN) {
    return ws;
  }
  if (ws.readyState > ws.OPEN) {
    throw new Error(`The BiDi web socket at ${ws.url} is not open`);
  }

  let errorListener;
  let openListener;
  let timer: NodeJS.Timeout | undefined;
  // The socket is in CONNECTING state. Wait up to `timeoutMs` until it is open
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The BiDi web socket at ${ws.url} did not ` + `open after ${timeoutMs}ms timeout`)),
        timeoutMs,
      );
      ws.once('error', reject);
      errorListener = reject;
      ws.once('open', resolve);
      openListener = resolve;
    });
  } finally {
    clearTimeout(timer);
    if (errorListener) {
      ws.off('error', errorListener);
    }
    if (openListener) {
      ws.off('open', openListener);
    }
  }
  return ws;
}

/**
 * 'close' events can report reserved codes like 1005 and 1006, which RFC 6455 forbids in a close
 * frame and ws throws on, so anything ws would reject is replaced with an internal error
 */
function toSendableCloseCode(code: number): number {
  const isStandard =
    code >= WebSocketCloseCode.NORMAL_CLOSURE &&
    code <= WebSocketCloseCode.BAD_GATEWAY &&
    !RESERVED_CLOSE_CODES.includes(code);
  const isApplication = code >= MIN_APPLICATION_CLOSE_CODE && code <= MAX_APPLICATION_CLOSE_CODE;
  return isStandard || isApplication ? code : WebSocketCloseCode.INTERNAL_ERROR;
}

// #endregion
