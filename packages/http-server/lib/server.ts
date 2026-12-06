import http from 'node:http';
import type {Server as HttpServer} from 'node:http';
import https from 'node:https';
import os from 'node:os';

import {DEFAULT_BASE_PATH, METHOD_MAP} from '@appium/base-driver';
import type {RouteConfiguringFunction} from '@appium/base-driver';
import {fs, timing, net} from '@appium/support';
import type {
  AppiumServer,
  ExternalDriver,
  MethodMap,
  ServerArgs,
  StringRecord,
  UpdateServerCallback,
} from '@appium/types';
import bodyParser from 'body-parser';
import express from 'express';
import type {Express, Router} from 'express';
import methodOverride from 'method-override';

import {endLogFormatter, startLogFormatter} from './express-logging.js';
import {log} from './logger.js';
import {
  allowCrossDomain,
  catch404Handler,
  catchAllHandler,
  defaultToJSONContentType,
  unknownMethodHandler,
  handleIdempotency,
  handleLogContext,
  handleUpgrade,
  parseJsonBody,
  rejectBrowserOrigin,
  rejectForeignHosts,
  rejectInvalidJsonOnExtensionRoutes,
  createHostValidator,
  tryHandleWebSocketUpgrade,
  type HostPredicate,
} from './middleware/index.js';
import {isBroadcastIp, logServerAddress, V4_BROADCAST_IP} from './network.js';
import {
  addWebSocketHandler,
  getWebSocketHandlers,
  removeAllWebSocketHandlers,
  removeWebSocketHandler,
} from './websocket.js';

const KEEP_ALIVE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

/** Options for {@linkcode server} */
export interface ServerOpts {
  routeConfiguringFunction: RouteConfiguringFunction;
  port: number;
  cliArgs?: Partial<ServerArgs>;
  hostname?: string;
  allowCors?: boolean;
  basePath?: string;
  extraMethodMap?: MethodMap<ExternalDriver>;
  serverUpdaters?: UpdateServerCallback[];
  keepAliveTimeout?: number;
  requestTimeout?: number;
}

/** Options for {@linkcode configureServer} */
export interface ConfigureServerOpts {
  app: Express;
  addRoutes: RouteConfiguringFunction;
  allowCors?: boolean;
  basePath?: string;
  extraMethodMap?: MethodMap<ExternalDriver>;
  webSocketsMapping?: StringRecord;
  useLegacyUpgradeHandler?: boolean;
  /** Hostnames the server expects to be addressed by; accepted in addition to IPs and loopback names. */
  allowedHostnames?: string[];
  /**
   * Reject requests whose Host header is neither an IP address, a loopback name, nor one of
   * `allowedHostnames` (a DNS-rebinding hardening). Off by default: strict host validation breaks
   * deployments where the server is addressed by names the server does not know, such as reverse
   * proxies, Docker service names or mDNS names.
   */
  denyForeignHosts?: boolean;
  /** Validator built once by {@linkcode server} and shared with the native upgrade path. */
  isAllowedHost?: HostPredicate;
  /** Router mounted before any route is registered; see {@linkcode AppiumServer.frontRouter}. */
  frontRouter: Router;
}

/** Options for {@linkcode configureHttp} */
export interface ConfigureHttpOpts {
  httpServer: HttpServer;
  /** Normalized base path the server is mounted at */
  basePath: string;
  reject: (error?: unknown) => void;
  allowCors?: boolean;
  keepAliveTimeout: number;
  gracefulShutdownTimeout?: number;
  /** Reject requests (and WebSocket upgrades) whose Host header is foreign */
  denyForeignHosts?: boolean;
  /** Validator built once by {@linkcode server} and shared with the Express middleware. */
  isAllowedHost?: HostPredicate;
  /** Hostnames the server expects to be addressed by; accepted in addition to IPs and loopback names */
  allowedHostnames?: string[];
}

/** Options for {@linkcode startServer} */
export interface StartServerOpts {
  httpServer: HttpServer;
  port: number;
  hostname?: string;
  keepAliveTimeout: number;
  requestTimeout?: number;
}

/**
 * @param opts - Server options
 * @returns Promise resolving to the Appium server instance
 */
export async function server(opts: ServerOpts): Promise<AppiumServer> {
  const {
    routeConfiguringFunction,
    port,
    hostname,
    cliArgs = {},
    allowCors = false,
    basePath = DEFAULT_BASE_PATH,
    extraMethodMap = {},
    serverUpdaters = [],
    keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS,
    requestTimeout,
  } = opts;

  const app = express();
  const httpServer = await createServer(app, cliArgs);
  const normalizedBasePath = normalizeBasePath(basePath);

  return await new Promise<AppiumServer>((resolve, reject) => {
    // we use a promise here because some elements of server start failure only happen in
    // httpServer listeners. The async IIFE runs setup serially (e.g. plugin updates) while
    // configureHttp can still reject via the listener registered below.
    void (async () => {
      try {
        const denyForeignHosts = cliArgs.denyForeignHosts === true;
        const allowedHostnames = [hostname, cliArgs.address].filter(
          (h): h is string => typeof h === 'string' && h.length > 0 && !isBroadcastIp(h),
        );
        // BiDi advertises the machine hostname when the server listens on a broadcast
        // address, so keep that name reachable instead of making the URL the server
        // hands out unusable. `hostname` is what gets bound, so it takes precedence over
        // `cliArgs.address` for programmatic callers.
        if (denyForeignHosts && isBroadcastIp(hostname ?? cliArgs.address ?? '')) {
          allowedHostnames.push(os.hostname());
        }
        // Build the validator once and share it between the Express middleware and the
        // native upgrade path.
        const isAllowedHost = denyForeignHosts ? createHostValidator(allowedHostnames) : null;
        const appiumServer = configureHttp({
          httpServer,
          basePath: normalizedBasePath,
          reject,
          allowCors,
          keepAliveTimeout,
          gracefulShutdownTimeout: cliArgs.shutdownTimeout,
          denyForeignHosts,
          allowedHostnames,
          isAllowedHost: isAllowedHost ?? undefined,
        });
        const useLegacyUpgradeHandler = !hasShouldUpgradeCallback(httpServer);
        configureServer({
          app,
          addRoutes: routeConfiguringFunction,
          allowCors,
          allowedHostnames,
          denyForeignHosts,
          isAllowedHost: isAllowedHost ?? undefined,
          basePath: normalizedBasePath,
          extraMethodMap,
          webSocketsMapping: appiumServer.webSocketsMapping,
          useLegacyUpgradeHandler,
          frontRouter: appiumServer.frontRouter,
        });
        // allow extensions to update the app and http server objects
        const appRoutesBefore = app.router.stack.length;
        const frontRoutesBefore = appiumServer.frontRouter.stack.length;
        for (const updater of serverUpdaters) {
          await updater(app, appiumServer, cliArgs);
        }
        // A route added above is not a WebDriver command. A bad JSON body is invalid argument
        // when it matches, before that route's handler runs.
        rejectInvalidJsonOnExtensionRoutes(app, appiumServer.frontRouter, appRoutesBefore, frontRoutesBefore);

        // After extension routes, so a method added on a known URL still matches.
        // Express matches the path once. Anything left on that path is unknown method.
        for (const [commandPath, methods] of Object.entries({...METHOD_MAP, ...extraMethodMap})) {
          app.all(`${normalizedBasePath}${commandPath}`, unknownMethodHandler(Object.keys(methods).join(', ')));
        }
        // The catch-all stays last so a URL that is not a command can still 404.
        app.all('/{*all}', catch404Handler);

        await startServer({
          httpServer,
          hostname,
          port,
          keepAliveTimeout,
          requestTimeout,
        });

        const protocol = appiumServer.isSecure() ? 'https' : 'http';
        const displayAddress = hostname ?? V4_BROADCAST_IP;
        const bracketedAddress = net.formatHostnameForUrl(displayAddress);
        logServerAddress(`${protocol}://${bracketedAddress}:${port}${normalizedBasePath}`);

        resolve(appiumServer);
      } catch (err) {
        reject(err);
      }
    })();
  });
}

/**
 * Sets up Express middleware and routes.
 *
 * @param opts - Configuration options
 */
export function configureServer(opts: ConfigureServerOpts): void {
  const {
    app,
    addRoutes,
    allowCors = false,
    allowedHostnames = [],
    denyForeignHosts = false,
    isAllowedHost,
    basePath: rawBasePath = DEFAULT_BASE_PATH,
    extraMethodMap = {},
    webSocketsMapping = {},
    useLegacyUpgradeHandler = true,
    frontRouter,
  } = opts;
  const basePath = normalizeBasePath(rawBasePath);

  app.use(endLogFormatter);
  app.use(handleLogContext);
  const hostValidator = isAllowedHost ?? (denyForeignHosts ? createHostValidator(allowedHostnames) : null);
  if (hostValidator) {
    app.use(rejectForeignHosts(hostValidator));
  }
  // Apply before parsing, routing, and idempotent replay so error and proxy responses are covered too.
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });

  // Only use legacy Express middleware for WebSocket upgrades if shouldUpgradeCallback is not available.
  // When shouldUpgradeCallback is available, upgrades are handled directly on the HTTP server
  // to avoid Express middleware timeout issues with long-lived connections
  if (useLegacyUpgradeHandler) {
    app.use(handleUpgrade(webSocketsMapping, allowCors));
  }
  app.use(allowCors ? allowCrossDomain : rejectBrowserOrigin);
  app.use(handleIdempotency);
  app.use(defaultToJSONContentType);
  app.use(bodyParser.urlencoded({extended: true}));
  app.use(methodOverride());

  app.use(parseJsonBody);

  // set up start logging (which depends on bodyParser doing its thing)
  app.use(startLogFormatter);

  // mounted before any route, so middleware added later (e.g. via `updateServer`) still runs first
  app.use(frontRouter);

  addRoutes(app, {basePath, extraMethodMap});

  // Express only passes errors to an error handler registered after the middleware
  // that raised them, so this one must be the last of all.
  app.use(catchAllHandler);
}

/**
 * Normalize base path string (leading slash, no trailing slash).
 *
 * @param basePath - Raw base path
 * @returns Normalized base path
 */
export function normalizeBasePath(basePath: string): string {
  if (typeof basePath !== 'string') {
    throw new Error(`Invalid path prefix ${JSON.stringify(basePath)}`);
  }

  // ensure the path prefix does not end in '/', since our method map starts all paths with '/'
  basePath = basePath.replace(/\/$/, '');

  // likewise, ensure the path prefix does always START with /, unless the path
  // is empty meaning no base path at all
  if (basePath !== '' && !basePath.startsWith('/')) {
    basePath = `/${basePath}`;
  }

  return basePath;
}

async function createServer(app: Express, cliArgs?: Partial<ServerArgs>): Promise<HttpServer> {
  const {sslCertificatePath, sslKeyPath} = cliArgs ?? {};
  if (!sslCertificatePath && !sslKeyPath) {
    return http.createServer(app);
  }
  if (!sslCertificatePath || !sslKeyPath) {
    throw new Error(`Both certificate path and key path must be provided to enable TLS`);
  }

  const certKey = [sslCertificatePath, sslKeyPath];
  const [certExists, keyExists] = await Promise.all(certKey.map((p) => fs.exists(p)));
  for (const [exists, desc, p] of [
    [certExists, 'certificate', sslCertificatePath],
    [keyExists, 'key', sslKeyPath],
  ]) {
    if (!exists) {
      throw new Error(`The provided SSL ${desc} at '${p}' does not exist or is not accessible`);
    }
  }
  const [cert, key] = (await Promise.all(certKey.map((p) => fs.readFile(p, 'utf8')))) as [string, string];
  log.debug('Enabling TLS on the server using the provided certificate');

  return https.createServer({cert, key}, app) as unknown as HttpServer;
}

/**
 * Attaches Appium-specific behavior to the HTTP server and returns it as {@linkcode AppiumServer}.
 * Mutates the `httpServer` parameter.
 *
 * @param opts - Configuration options
 * @returns The same server instance typed as AppiumServer
 */
export function configureHttp({
  httpServer,
  basePath,
  reject,
  allowCors,
  keepAliveTimeout,
  gracefulShutdownTimeout,
  denyForeignHosts = false,
  allowedHostnames = [],
  isAllowedHost,
}: ConfigureHttpOpts): AppiumServer {
  const appiumServer = Object.assign(httpServer, {
    webSocketsMapping: {},
    frontRouter: express.Router(),
    basePath,
    addWebSocketHandler,
    removeWebSocketHandler,
    removeAllWebSocketHandlers,
    getWebSocketHandlers,
    isSecure: () => httpServer instanceof https.Server,
  }) as unknown as AppiumServer;

  // This avoids Express middleware timeout issues with long-lived WebSocket connections
  // See: https://github.com/appium/appium/issues/20760
  // See: https://github.com/nodejs/node/pull/59824
  if (hasShouldUpgradeCallback(httpServer)) {
    // shouldUpgradeCallback only returns a boolean to indicate if the upgrade should proceed
    (
      appiumServer as unknown as {shouldUpgradeCallback?: (req: http.IncomingMessage) => boolean}
    ).shouldUpgradeCallback = (req) => String(req.headers?.upgrade ?? '').toLowerCase() === 'websocket';
    // the native upgrade path bypasses the Express middleware entirely, so the
    // Host check must be applied here too, before any WebSocket handler runs
    const hostValidator = isAllowedHost ?? (denyForeignHosts ? createHostValidator(allowedHostnames) : null);
    appiumServer.on('upgrade', (req, socket, head) => {
      if (
        !tryHandleWebSocketUpgrade({
          req,
          socket,
          head,
          webSocketsMapping: appiumServer.webSocketsMapping,
          allowCors,
          isAllowedHost: hostValidator ?? undefined,
        })
      ) {
        socket.destroy();
      }
    });
  }

  // http.Server.close() only stops new connections, but we need to wait until
  // all connections are closed and the `close` event is emitted
  const originalClose = appiumServer.close.bind(appiumServer) as (callback?: (err?: Error | null) => void) => void;
  appiumServer.close = async () =>
    await new Promise<void>((_resolve, _reject) => {
      log.info('Closing Appium HTTP server');
      const timer = new timing.Timer().start();
      const onTimeout = setTimeout(() => {
        if ((gracefulShutdownTimeout ?? 0) > 0) {
          log.info(
            `Not all active connections have been closed within ${gracefulShutdownTimeout}ms. ` +
              `This timeout might be customized by the --shutdown-timeout command line ` +
              `argument. Closing the server anyway.`,
          );
        }
        process.exit(process.exitCode ?? 0);
      }, gracefulShutdownTimeout ?? 0);
      const onClose = () => {
        log.info(
          `Appium HTTP server has been successfully closed after ` +
            `${timer.getDuration().asMilliSeconds.toFixed(0)}ms`,
        );
        clearTimeout(onTimeout);
        _resolve();
      };
      httpServer.once('close', onClose);
      originalClose((err?: Error | null) => {
        if (err) {
          clearTimeout(onTimeout);
          httpServer.removeListener('close', onClose);
          _reject(err);
        }
      });
    });

  appiumServer.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRNOTAVAIL') {
      log.error('Could not start REST http interface listener. ' + 'Requested address is not available.');
    } else {
      log.error(
        'Could not start REST http interface listener. The requested ' +
          'port may already be in use. Please make sure there is no ' +
          'other instance of this server running already.',
      );
    }
    reject(err);
  });

  appiumServer.on('connection', (socket) => socket.setTimeout(keepAliveTimeout));

  return appiumServer;
}

async function startServer({
  httpServer,
  port,
  hostname,
  keepAliveTimeout,
  requestTimeout,
}: StartServerOpts): Promise<void> {
  // If the hostname is omitted, the server will accept connections on any IP address
  const startPromise = new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.removeListener('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(port, hostname);
  });
  httpServer.keepAliveTimeout = keepAliveTimeout;
  if (Number.isInteger(requestTimeout)) {
    httpServer.requestTimeout = Number(requestTimeout);
  }
  // headers timeout must be greater than keepAliveTimeout
  httpServer.headersTimeout = keepAliveTimeout + 5 * 1000;
  await startPromise;
}

/**
 * Checks if the server supports `shouldUpgradeCallback` (Node.js v22.21.0+ / v24.9.0+).
 *
 * @param server - The HTTP server instance
 * @returns true if shouldUpgradeCallback is available
 */
function hasShouldUpgradeCallback(server: HttpServer): boolean {
  // Check if shouldUpgradeCallback is available on http.Server
  // This is a runtime check that works regardless of TypeScript types
  try {
    return typeof (server as unknown as {shouldUpgradeCallback?: unknown}).shouldUpgradeCallback !== 'undefined';
  } catch {
    return false;
  }
}
