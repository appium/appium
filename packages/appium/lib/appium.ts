import {
  AppiumIpc,
  BaseDriver,
  CREATE_SESSION_COMMAND,
  DELETE_SESSION_COMMAND,
  DriverCore,
  errors,
  type ExtensionCore,
  generateDriverLogPrefix,
  getProxyReq,
  GET_STATUS_COMMAND,
  isProtocolResponseEnvelope,
  markResponseEnvelope,
  isSessionCommand,
  isW3cCaps,
  LIST_DRIVER_COMMANDS_COMMAND,
  LIST_DRIVER_EXTENSIONS_COMMAND,
  promoteAppiumOptions,
  promoteAppiumOptionsForObject,
  PROTOCOLS,
  runWithCommandTimeout,
  withoutProxyReq,
} from '@appium/base-driver';
import {util, net, node} from '@appium/support';
import type {
  AppiumServer,
  DriverCaps,
  DriverOpts,
  ExternalDriver,
  HTTPMethod,
  IAppiumIpc,
  Plugin,
  PluginClass,
  PluginCommand,
  RouteMatcher,
  StringRecord,
  TimestampedMultiSessionData,
  W3CDriverCaps,
} from '@appium/types';
import type WebSocket from 'ws';

import * as bidiCommands from './bidi/commands.js';
import {BIDI_BASE_PATH, DRIVER_TYPE, SESSION_DISCOVERY_FEATURE} from './constants.js';
import type {DriverConfig} from './extension/driver-config.js';
import {APPIUM_VER, getBuildInfo, updateBuildInfo} from './helpers/build.js';
import {
  makeNonW3cCapsError,
  parseCapsForInnerDriver,
  type ParsedDriverCaps,
  pullSettings,
} from './helpers/capability.js';
import * as insecureFeatures from './insecure-features.js';
import * as inspectorCommands from './inspector-commands.js';
import {captureExtensionDefaults} from './schema/schema.js';
import {pickBy} from './utils/index.js';

const desiredCapabilityConstraints = {
  automationName: {
    presence: true,
    isString: true,
  },
  platformName: {
    presence: true,
    isString: true,
  },
} as const;

/** How long a shutdown waits for a driver to end a session that it has not finished starting. */
const START_TEARDOWN_TIMEOUT_MS = 2000;

export type AppiumDriverConstraints = typeof desiredCapabilityConstraints;
export type W3CAppiumDriverCaps = W3CDriverCaps<AppiumDriverConstraints>;

/**
 * {@link DriverCaps} with `webSocketUrl` widened to `string`: the client sends it as a boolean,
 * but the inner driver's response carries the resolved BiDi URL as a string.
 */
type DriverCapsWithBidiUrl = Omit<DriverCaps<AppiumDriverConstraints>, 'webSocketUrl'> & {
  webSocketUrl?: string | boolean;
};

/** Result shape for umbrella {@link AppiumDriver.createSession} / {@link AppiumDriver.deleteSession}. */
interface SessionHandlerResult<V = unknown> {
  value?: V;
  error?: Error;
  protocol?: string;
}

type SessionHandlerCreateResult = SessionHandlerResult<[string, DriverCapsWithBidiUrl, string | undefined]>;

type SessionHandlerDeleteResult = SessionHandlerResult<void>;

/** A session whose creation is not complete yet. */
interface SessionStart {
  driver: ExternalDriver;
  /** Resolved when the creation is over, including the cleanup of a session that could not be created. */
  finished: PromiseWithResolvers<void>;
  /** Resolved when the server cannot wait for the driver any longer. */
  abandoned: PromiseWithResolvers<void>;
  /** Set when the server ends the driver before the creation is complete. */
  teardown?: Promise<void>;
}

/** @internal Not part of {@link ExternalDriver}; used only when wiring session IPC. */
type IpcAssignable = {
  assignIpc: (ipc: IAppiumIpc) => Promise<void>;
};

/**
 * Umbrella driver: owns the session table, loads platform drivers and plugins, and routes
 * commands to the right session driver or plugin chain.
 */
export class AppiumDriver extends DriverCore<AppiumDriverConstraints> {
  readonly sessions: Record<string, ExternalDriver> = {};

  /**
   * The umbrella driver does not observe its own command timeout; inner session drivers do.
   */
  override newCommandTimeoutMs = 0;

  /** Filled during server bootstrap; keep this map instance (do not reassign). */
  readonly pluginClasses = new Map<PluginClass, string>();

  readonly sessionPlugins: Record<string, Plugin[]> = {};

  readonly sessionIpcs: Record<string, AppiumIpc> = {};

  sessionlessPlugins: Plugin[] = [];

  /** Set during server init before listen; tests may assign a mock after construction. */
  driverConfig!: DriverConfig;

  /** Set when the HTTP server is created in server bootstrap. */
  server!: AppiumServer;

  readonly bidiSockets: Record<string, WebSocket[]> = {};

  readonly bidiProxyClients: Record<string, WebSocket> = {};

  readonly desiredCapConstraints = desiredCapabilityConstraints;

  readonly args!: DriverOpts<AppiumDriverConstraints>;

  onBidiConnection = bidiCommands.onBidiConnection;
  onBidiMessage = bidiCommands.onBidiMessage;
  onBidiServerError = bidiCommands.onBidiServerError;
  cleanupBidiSockets = bidiCommands.cleanupBidiSockets;

  configureGlobalFeatures = insecureFeatures.configureGlobalFeatures;
  configureDriverFeatures = insecureFeatures.configureDriverFeatures;

  listCommands = inspectorCommands.listCommands;
  listExtensions = inspectorCommands.listExtensions;

  private _isShuttingDown = false;

  // Sessions may start after another server has been initialized in the same process.
  private readonly getExtensionDefaults = captureExtensionDefaults();

  /** Inner driver deleteSession calls that are still running, by session id */
  private readonly pendingTeardowns = new Map<string, Promise<unknown>>();

  private readonly sessionStarts = new Set<SessionStart>();

  /**
   * @param opts - CLI/server options (address, port, security, default capabilities, etc.)
   */
  constructor(opts: DriverOpts<AppiumDriverConstraints>) {
    // It is necessary to set `--tmp` here since it should be set to
    // process.env.APPIUM_TMP_DIR once at an initial point in the Appium lifecycle.
    // The process argument will be referenced by BaseDriver.
    // Please call @appium/support.tempDir module to apply this benefit.
    if (opts.tmpDir) {
      process.env.APPIUM_TMP_DIR = opts.tmpDir;
    }

    super(opts);

    this.args = {...opts};

    // allow this to happen in the background, so no `await`
    void (async () => {
      try {
        await updateBuildInfo();
      } catch (e: unknown) {
        // make sure we catch any possible errors to avoid unhandled rejections
        const msg = e instanceof Error ? e.message : String(e);
        this.log.debug(`Cannot fetch Appium build info: ${msg}`);
      }
    })();
  }

  /** The umbrella driver does not queue commands; inner session drivers may. */
  override get isCommandsQueueEnabled(): boolean {
    return false;
  }

  /** Whether a non-null session id is registered on this server. */
  override sessionExists(sessionId: string): boolean {
    const dstSession = this.sessions[sessionId];
    return Boolean(dstSession && dstSession.sessionId !== null);
  }

  /** Active automation driver for the session, or `null` if unknown. */
  override driverForSession(sessionId: string): ExternalDriver | null {
    return this.sessions[sessionId] ?? null;
  }

  /**
   * WebDriver status payload (readiness message and build metadata).
   * @see https://www.w3.org/TR/webdriver/#dfn-status
   */
  override async getStatus() {
    const statusObj = this._isShuttingDown
      ? {
          ready: false,
          message: 'The server is shutting down',
        }
      : {
          ready: true,
          message: 'The server is ready to accept new connections',
        };
    return {
      ...statusObj,
      build: structuredClone(getBuildInfo()),
    };
  }

  /**
   * Marks the server as shutting down, rejects new sessions and ends all sessions (forced unexpected
   * shutdown), including the ones that are still starting.
   */
  async shutdown(reason: string | null = null): Promise<void> {
    this._isShuttingDown = true;
    await Promise.all([
      this.deleteAllSessions({force: true, reason: reason ?? undefined}),
      this.endStartingSessions(reason ?? undefined),
    ]);
  }

  /**
   * Retrieve information about all active sessions.
   * Results are returned only if the `session_discovery` insecure feature is enabled.
   */
  async getAppiumSessions(): Promise<TimestampedMultiSessionData[]> {
    this.assertFeatureEnabled(SESSION_DISCOVERY_FEATURE);
    return Object.entries(this.sessions).map(([id, driver]) => ({
      id,
      created: driver.sessionCreationTimestampMs,
      capabilities: driver.caps as DriverCaps<AppiumDriverConstraints>,
    }));
  }

  /** Logs BaseDriver version lines when starting a new inner-driver session. */
  printNewSessionAnnouncement(driverName: string, driverVersion?: string, driverBaseVersion?: string): void {
    this.log.info(
      driverVersion
        ? `Appium v${APPIUM_VER} creating new ${driverName} (v${driverVersion}) session`
        : `Appium v${APPIUM_VER} creating new ${driverName} session`,
    );
    this.log.info(`Checking BaseDriver versions for Appium and ${driverName}`);
    this.log.info(
      AppiumDriver.baseVersion
        ? `Appium's BaseDriver version is ${AppiumDriver.baseVersion}`
        : `Could not determine Appium's BaseDriver version`,
    );
    this.log.info(
      driverBaseVersion
        ? `${driverName}'s BaseDriver version is ${driverBaseVersion}`
        : `Could not determine ${driverName}'s BaseDriver version`,
    );
  }

  /**
   * CLI arguments object for a plugin (from server config). Empty object if none were passed.
   */
  getCliArgsForPlugin(extName: string): StringRecord {
    return (this.args.plugin?.[extName] ?? {}) as StringRecord;
  }

  /**
   * CLI arguments for a driver, omitting keys that match schema defaults (unlike
   * {@link AppiumDriver.getCliArgsForPlugin}, which returns defaults explicitly). `undefined` if
   * there is nothing to pass after omitting defaults.
   */
  getCliArgsForDriver(extName: string): StringRecord | undefined {
    const allCliArgsForExt = this.args.driver?.[extName] as StringRecord | undefined;
    if (util.isEmpty(allCliArgsForExt)) {
      return undefined;
    }

    const defaults = this.getExtensionDefaults(DRIVER_TYPE, extName);
    const cliArgs = util.isEmpty(defaults)
      ? allCliArgsForExt
      : pickBy(
          allCliArgsForExt as Record<string, unknown>,
          (value, key) => !util.isEqual(defaults[key as string], value),
        );
    return util.isEmpty(cliArgs) ? undefined : (cliArgs as StringRecord);
  }

  /**
   * Creates a session: picks an inner driver from caps, runs plugin hooks, and returns a protocol
   * envelope with either `[sessionId, caps, protocol]` or an error.
   *
   * @param rawW3cCapabilities - the new session capabilities in W3C format
   */
  async createSession(rawW3cCapabilities: W3CAppiumDriverCaps): Promise<SessionHandlerCreateResult> {
    const defaultCapabilities = promoteAppiumOptionsForObject(structuredClone(this.args.defaultCapabilities ?? {}));
    const defaultSettings = pullSettings(defaultCapabilities as StringRecord);
    if (!isW3cCaps(rawW3cCapabilities)) {
      throw makeNonW3cCapsError();
    }
    const w3cCapabilities = promoteAppiumOptions(structuredClone(rawW3cCapabilities));
    const sharedSettings = {
      ...defaultSettings,
      ...pullSettings(w3cCapabilities.alwaysMatch ?? {}),
    };
    if (w3cCapabilities.firstMatch === undefined) {
      w3cCapabilities.firstMatch = [{}];
    }
    // Carry each candidate's settings through capability selection independently.
    for (const firstMatchEntry of w3cCapabilities.firstMatch ?? []) {
      const settings = {...sharedSettings, ...pullSettings(firstMatchEntry)};
      if (util.isPlainObject(firstMatchEntry) && !util.isEmpty(settings)) {
        (firstMatchEntry as StringRecord)['appium:settings'] = settings;
      }
    }

    const protocol = PROTOCOLS.W3C;
    let innerSessionId: string;
    let registeredSessionId: string | undefined;
    let dCaps: DriverCapsWithBidiUrl;
    let sessionStart: SessionStart | undefined;
    try {
      // Parse the caps into a format that the InnerDriver will accept
      const parsedCaps = parseCapsForInnerDriver<AppiumDriverConstraints>(
        w3cCapabilities,
        this.desiredCapConstraints,
        defaultCapabilities,
      );

      if ('error' in parsedCaps && parsedCaps.error) {
        throw parsedCaps.error;
      }
      const {desiredCaps, processedW3CCapabilities} = parsedCaps as ParsedDriverCaps<AppiumDriverConstraints>;
      const w3cSettings = pullSettings(desiredCaps);
      pullSettings(processedW3CCapabilities.alwaysMatch);

      const {
        driver: InnerDriver,
        version: driverVersion,
        driverName,
      } = await this.driverConfig.findMatchingDriver(desiredCaps);
      this.printNewSessionAnnouncement(InnerDriver.name, driverVersion, InnerDriver.baseVersion);

      this.assertNotShuttingDown();
      if (this.args.sessionOverride) {
        await this.deleteAllSessions();
        this.assertNotShuttingDown();
      }

      const driverInstance = new InnerDriver(this.args, true) as unknown as ExternalDriver;
      sessionStart = this.trackSessionStart(driverInstance);

      this.configureDriverFeatures(driverInstance, driverName);

      // We also want to assign any new Bidi Commands that the driver has specified, including all
      // the standard bidi commands. But add a method existence guard since some old driver class
      // instances might not have this method
      if (typeof driverInstance.updateBidiCommands === 'function') {
        driverInstance.updateBidiCommands(InnerDriver.newBidiCommands ?? {});
      }

      // Likewise, any driver-specific CLI args that were passed in should be assigned directly to
      // the driver so that they cannot be mimicked by a malicious user sending in capabilities
      const cliArgs = this.getCliArgsForDriver(driverName);
      if (cliArgs !== undefined) {
        (driverInstance as ExternalDriver & {cliArgs?: StringRecord}).cliArgs = cliArgs;
      }

      // This assignment is required for correct web sockets functionality inside the driver
      // Drivers/plugins might also want to know where they are hosted

      // XXX: temporary hack to work around #16747
      driverInstance.server = this.server;
      driverInstance.serverHost = this.args.address;
      driverInstance.serverPort = this.args.port;
      driverInstance.serverPath = this.basePath;

      // Some backends start acting on the app during createSession, before updateSettings can run.
      if (!util.isEmpty(w3cSettings)) {
        driverInstance.initialSettings = node.deepFreeze(structuredClone(w3cSettings));
      }

      const createdSession = await Promise.race([
        driverInstance.createSession(processedW3CCapabilities as never),
        sessionStart.abandoned.promise,
      ]);
      if (!createdSession) {
        throw makeShuttingDownError();
      }
      [innerSessionId, dCaps] = createdSession as [string, DriverCapsWithBidiUrl];
      this.sessions[innerSessionId] = driverInstance;
      registeredSessionId = innerSessionId;
      // create an IPC channel for the driver and all plugins on this session
      this.sessionIpcs[innerSessionId] = new AppiumIpc({
        maxObjSize: this.args.maxIpcDataSize,
        maxTopics: this.args.maxIpcTopics,
        log: driverInstance.log,
      });
      this.attachUnexpectedShutdownHandler(driverInstance, innerSessionId);
      this.assertNotShuttingDown();
      const extDriver = driverInstance as unknown as IpcAssignable;
      await Promise.race([extDriver.assignIpc(this.sessionIpcs[innerSessionId]), sessionStart.abandoned.promise]);

      this.log.info(
        `New ${InnerDriver.name} session created successfully, session ` +
          `${innerSessionId} added to master session list`,
      );

      // apply initial values to Appium settings (if provided)
      if (driverInstance.isW3CProtocol() && !util.isEmpty(w3cSettings)) {
        this.log.info(
          `Applying the initial values to Appium settings parsed from W3C caps: ` + JSON.stringify(w3cSettings),
        );
        await Promise.race([driverInstance.updateSettings(w3cSettings), sessionStart.abandoned.promise]);
      }

      // if the user has asked for bidi support, send our bidi url back to the user. The inner
      // driver will need to have already saved any internal bidi urls it might want to proxy to,
      // cause we are going to overwrite that information here!
      if (dCaps.webSocketUrl) {
        const {address, port} = this.args;
        const scheme = `ws${this.server.isSecure() ? 's' : ''}`;
        const host = bidiCommands.determineBiDiHost(address);
        const urlHost = net.formatHostnameForUrl(host);
        const bidiUrl = `${scheme}://${urlHost}:${port}${this.basePath}${BIDI_BASE_PATH}/${innerSessionId}`;
        this.log.info(
          `Upstream driver responded with webSocketUrl ${dCaps.webSocketUrl}, will rewrite to ` +
            `${bidiUrl} for response to client`,
        );
        dCaps.webSocketUrl = bidiUrl;
      }

      this.assertNotShuttingDown();
      // The session becomes idle only after all initialization has completed.
      await driverInstance.startNewCommandTimeout();
    } catch (error: unknown) {
      if (sessionStart && registeredSessionId) {
        await Promise.race([
          this.cleanupLateSession(sessionStart, registeredSessionId),
          sessionStart.abandoned.promise,
        ]);
      }
      return markResponseEnvelope({
        protocol,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    } finally {
      if (sessionStart) {
        this.sessionStarts.delete(sessionStart);
        sessionStart.finished.resolve();
      }
    }

    return markResponseEnvelope({
      protocol,
      value: [innerSessionId, dCaps, protocol],
    });
  }

  /**
   * Subscribes to the inner driver’s unexpected-shutdown hook so Appium can drop the session and
   * notify plugins.
   */
  attachUnexpectedShutdownHandler(driver: ExternalDriver, innerSessionId: string): void {
    const onShutdown = async (cause: Error = new Error('Unknown error')) => {
      this.log.warn(`Ending session, cause was '${cause.message}'`);

      if (this.sessionPlugins[innerSessionId]) {
        for (const plugin of this.sessionPlugins[innerSessionId]) {
          if (typeof plugin.onUnexpectedShutdown === 'function') {
            this.log.debug(`Plugin ${plugin.name} defines an unexpected shutdown handler; calling it now`);
            try {
              await plugin.onUnexpectedShutdown(driver, cause);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              this.log.warn(`Got an error when running plugin ${plugin.name} shutdown handler: ${message}`);
            }
          } else {
            this.log.debug(`Plugin ${plugin.name} does not define an unexpected shutdown handler`);
          }
        }
      }

      this.log.info(`Removing session '${innerSessionId}' from our master session list`);
      this.cleanupBidiSockets(innerSessionId);
      this.deleteLinkedSessionObjects(innerSessionId);
    };

    if (typeof driver.onUnexpectedShutdown === 'function') {
      driver.onUnexpectedShutdown(onShutdown);
    } else {
      this.log.warn(
        `Failed to attach the unexpected shutdown listener. ` +
          `Is 'onUnexpectedShutdown' method available for '${driver.constructor.name}'?`,
      );
    }
  }

  /**
   * Ends one session: removes it from the master list immediately, then delegates to the inner
   * driver’s `deleteSession`.
   */
  async deleteSession(sessionId: string): Promise<SessionHandlerDeleteResult> {
    const dstSession: ExternalDriver | undefined = this.sessions[sessionId];
    try {
      // this may not be correct, but if `dstSession` was falsy, the call to `deleteSession()` would
      // throw anyway.
      if (!dstSession) {
        throw new Error('Session not found');
      }
      // The inner driver may take a while to clean up, and must not get any other command or a
      // second deleteSession call meanwhile
      delete this.sessions[sessionId];
      this.cleanupBidiSockets(sessionId);
      const teardown = dstSession.deleteSession(sessionId);
      this.pendingTeardowns.set(sessionId, teardown);

      return markResponseEnvelope({
        protocol: PROTOCOLS.W3C,
        value: await teardown,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.error(`Had trouble ending session ${sessionId}: ${msg}`);
      return markResponseEnvelope({
        protocol: PROTOCOLS.W3C,
        error: e instanceof Error ? e : new Error(msg),
      });
    } finally {
      // regardless of whether the deleteSession completes successfully or not
      // make the session unavailable, because who knows what state it might
      // be in otherwise
      if (dstSession) {
        this.pendingTeardowns.delete(sessionId);
        this.log.info(`Removing session ${sessionId} from our master session list`);
        this.deleteLinkedSessionObjects(sessionId);
      }
    }
  }

  /**
   * Ends every active session, either by normal `deleteSession` or by `startUnexpectedShutdown`
   * when `force` is true, and waits for the sessions that are already being deleted. With `force`
   * it leaves out the sessions that are still starting.
   */
  async deleteAllSessions(opts: {force?: boolean; reason?: string} = {}): Promise<void> {
    const {force = false, reason} = opts;
    const startingDrivers = new Set(force ? [...this.sessionStarts].map(({driver}) => driver) : []);
    const sessions = Object.entries(this.sessions).filter(([, drv]) => !startingDrivers.has(drv));
    const sessionsCount = sessions.length;
    // A second deleteSession or startUnexpectedShutdown call would run the driver teardown twice
    const teardowns = [...this.pendingTeardowns.values()];
    if (0 === sessionsCount && 0 === teardowns.length) {
      this.log.debug('There are no active sessions for cleanup');
      return;
    }

    if (sessionsCount) {
      this.log.debug(`Cleaning up ${util.pluralize('active session', sessionsCount, true)}`);
    }
    if (teardowns.length) {
      this.log.debug(`Waiting for ${util.pluralize('session', teardowns.length, true)} to finish deleting`);
    }
    const cleanupPromises = [
      ...(force
        ? sessions.map(([, drv]) => drv.startUnexpectedShutdown(reason ? new Error(reason) : undefined))
        : sessions.map(([id]) => this.deleteSession(id))),
      ...teardowns,
    ];
    await this.settleTeardowns(cleanupPromises);
  }

  /**
   * Plugin instances for a session id, or the shared sessionless list when `sessionId` is null.
   * Lazily builds sessionless instances on first use.
   */
  pluginsForSession(sessionId: string | null = null): Plugin[] {
    if (sessionId) {
      const existingPlugins = this.sessionPlugins[sessionId];
      if (existingPlugins) {
        return existingPlugins;
      }
      const driver = this.sessions[sessionId];
      if (!driver) {
        return [];
      }
      return (this.sessionPlugins[sessionId] = this.createPluginInstances(generateDriverLogPrefix(driver)));
    }

    if (util.isEmpty(this.sessionlessPlugins)) {
      this.sessionlessPlugins = this.createPluginInstances();
    }
    return this.sessionlessPlugins;
  }

  /**
   * Plugins that declare a method named `cmd` or a generic `handle` method, scoped to the given
   * session (or sessionless when `sessionId` is null).
   */
  pluginsToHandleCmd(cmd: string, sessionId: string | null = null): Plugin[] {
    return this.pluginsForSession(sessionId).filter((p) => canHandleCmd(p, cmd));
  }

  /**
   * One instance per registered plugin class. `driverId` becomes the plugin log prefix segment
   * when tied to a session driver; use `null` for sessionless plugins.
   */
  createPluginInstances(driverId: string | null = null): Plugin[] {
    const pluginInstances: Plugin[] = [];
    for (const [PluginClass, name] of this.pluginClasses.entries()) {
      const cliArgs = this.getCliArgsForPlugin(name);
      const plugin = new PluginClass(name, cliArgs, driverId);
      const extPlugin = plugin as Plugin & ExtensionCore;
      if (typeof extPlugin.updateBidiCommands === 'function') {
        extPlugin.updateBidiCommands(PluginClass.newBidiCommands ?? {});
      }
      pluginInstances.push(plugin);
    }
    return pluginInstances;
  }

  /**
   * Dispatches a WebDriver/Appium command: may run on this driver, a session’s inner driver, or
   * through a plugin chain, and normalizes the return value into a protocol-shaped result.
   */
  async executeCommand(cmd: string, ...args: any[]): Promise<SessionHandlerResult<unknown>> {
    // We have basically three cases for how to handle commands:
    // 1. handle getStatus (we do this as a special out of band case so it doesn't get added to an
    //    execution queue, and can be called while e.g. createSession is in progress)
    // 2. handle commands that this umbrella driver should handle, rather than the actual session
    //    driver (for example, deleteSession, or other non-session commands)
    // 3. handle session driver commands.
    // The tricky part is that because we support command plugins, we need to wrap any of these
    // cases with plugin handling.

    const isGetStatus = cmd === GET_STATUS_COMMAND;
    const isUmbrellaCmd = isAppiumDriverCommand(cmd);
    const isSessionCmd = isSessionCommand(cmd);

    // if a plugin overrode proxying for this command and that is why we are here instead of just
    // letting the protocol proxy the command entirely, get the request object for use later on
    const reqForProxy = getProxyReq();

    // first do some error checking. If we're requesting a session command execution, then make
    // sure that session actually exists on the session driver, and set the session driver itself
    let sessionId: string | null = null;
    let dstSession: ExternalDriver | null = null;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let driver: this | ExternalDriver = this;
    if (isSessionCmd) {
      sessionId = args.at(-1) as string;
      dstSession = this.sessions[sessionId] ?? null;
      if (!dstSession) {
        throw new Error(`The session with id '${sessionId}' does not exist`);
      }
      if (!isUmbrellaCmd) {
        driver = dstSession;
      }
    }

    // Each createSession call gets its own plugin instances, so that concurrent calls do not share them
    const newSessionPlugins = cmd === CREATE_SESSION_COMMAND ? this.createPluginInstances() : undefined;
    const sessionTracker = newSessionPlugins?.length ? this.createSessionTracker() : undefined;
    // get any plugins which are registered as handling this command
    const candidates = newSessionPlugins ?? this.pluginsForSession(sessionId);
    const plugins = candidates.filter((p) => canHandleCmd(p, cmd));

    // now we define a 'cmdHandledBy' object which will keep track of which plugins have handled this
    // command. we care about this because (a) multiple plugins can handle the same command, and
    // (b) there's no guarantee that a plugin will actually call the next() method which runs the
    // original command execution. This results in a situation where the command might be handled
    // by some but not all plugins, or by plugin(s) but not by the default behavior. So start out
    // this object declaring that the default handler has not been executed.
    const cmdHandledBy: Record<string, boolean> = {default: false};

    // now we define an async function which will be passed to plugins, and successively wrapped
    // if there is more than one plugin that can handle the command. To start off with, the async
    // function is defined as calling the default behavior, i.e., whichever of the 3 cases above is
    // the appropriate one
    const defaultBehavior = async () => {
      // if we're running with plugins, make sure we log that the default behavior is actually
      // happening so we can tell when the plugin call chain is unwrapping to the default behavior
      // if that's what happens
      if (plugins.length) {
        this.log.info(`Executing default handling behavior for command '${cmd}'`);
      }

      // if we make it here, we know that the default behavior is handled
      cmdHandledBy.default = true;

      if (reqForProxy) {
        // we would have proxied this command had a plugin not handled it, so the default behavior
        // is to do the proxy and retrieve the result internally so it can be passed to the plugin
        // in case it calls 'await next()'. This requires that the driver have defined
        // 'proxyCommand' and not just 'proxyReqRes'.
        if (!dstSession?.proxyCommand) {
          throw new NoDriverProxyCommandError();
        }
        return await dstSession.executeCommand(
          'proxyCommand',
          reqForProxy.originalUrl,
          reqForProxy.method as HTTPMethod,
          reqForProxy.body,
        );
      }

      if (isGetStatus) {
        return await this.getStatus();
      }

      if (isUmbrellaCmd) {
        // some commands, like deleteSession, we want to make sure to handle on *this* driver,
        // not the platform driver
        return await BaseDriver.prototype.executeCommand.call(this, cmd, ...args);
      }

      if (!dstSession) {
        throw new Error('Internal error: session command without a session driver');
      }
      return await dstSession.executeCommand(cmd, ...args);
    };

    // now take our default behavior, wrap it with any number of plugin behaviors, and run it
    const wrappedCmd = this.wrapCommandWithPlugins({
      driver,
      cmd,
      args,
      plugins,
      cmdHandledBy,
      next: sessionTracker?.wrap(defaultBehavior) ?? defaultBehavior,
    });
    // clear the ambient proxy request while the plugin/default chain runs, so a plugin that
    // re-enters executeCommand for a different command doesn't inherit and misuse this one
    const execute = () => withoutProxyReq(() => this.executeWrappedCommand(wrappedCmd));
    // Keep the timer suspended through the entire plugin chain, including work after next().
    // Plugins may handle a command themselves or continue processing after the driver returns.
    const res =
      dstSession && plugins.length
        ? await runWithCommandTimeout(dstSession, execute, {restart: cmd !== DELETE_SESSION_COMMAND})
        : await execute();

    this.logPluginHandlerReport(plugins, {cmd, cmdHandledBy});

    // And finally, if the command was createSession, we want to attach its plugin instances to the
    // new sessionId, so that plugins can share state between their createSession method and other
    // instance methods
    if (newSessionPlugins?.length) {
      const newSessionId =
        !res.error && Array.isArray(res.value) && typeof res.value[0] === 'string' ? res.value[0] : undefined;
      await sessionTracker?.settle(newSessionId);
      if (!newSessionId) {
        res.error ??= new Error('A createSession plugin did not return a session ID');
        return res;
      }
      this.log.info(`Attaching ${newSessionPlugins.length} plugins to session ID ${newSessionId}`);
      this.sessionPlugins[newSessionId] = newSessionPlugins;
      for (const p of newSessionPlugins as (Plugin & ExtensionCore)[]) {
        if (typeof p.updateLogPrefix === 'function') {
          p.updateLogPrefix(`${generateDriverLogPrefix(p)} <${generateDriverLogPrefix(this.sessions[newSessionId])}>`);
        }
        // we also want to assign the IPC channel for this session to the plugins
        const extPlugin = p as unknown as IpcAssignable;
        await extPlugin.assignIpc(this.sessionIpcs[newSessionId]);
      }
    }

    return res;
  }

  /** Builds an async chain: each plugin wraps `next` until the default driver behavior runs. */
  wrapCommandWithPlugins({
    driver,
    cmd,
    args,
    next,
    cmdHandledBy,
    plugins,
  }: {
    driver: AppiumDriver | ExternalDriver;
    cmd: string;
    args: any[];
    next: () => Promise<unknown>;
    cmdHandledBy: Record<string, boolean>;
    plugins: Plugin[];
  }): () => Promise<unknown> {
    if (plugins.length) {
      this.log.info(`Plugins which can handle cmd '${cmd}': ${plugins.map((p) => p.name).join(', ')}`);
    }

    // now we can go through each plugin and wrap `next` around its own handler, passing the *old*
    // next in so that it can call it if it wants to
    for (const plugin of plugins) {
      // need an IIFE here because we want the value of next that's passed to plugin.handle to be
      // exactly the value of next here before reassignment; we don't want it to be lazily
      // evaluated, otherwise we end up with infinite recursion of the last `next` to be defined.
      cmdHandledBy[plugin.name] = false; // we see a new plugin, so add it to the 'cmdHandledBy' object
      next = ((_next) => async () => {
        this.log.info(`Plugin ${plugin.name} is now handling cmd '${cmd}'`);
        cmdHandledBy[plugin.name] = true; // if we make it here, this plugin has attempted to handle cmd
        // first attempt to handle the command via a command-specific handler on the plugin
        const cmdHandler = (plugin as Plugin & Record<string, unknown>)[cmd];
        if (typeof cmdHandler === 'function') {
          // Command methods must run with plugin as `this` (detached property access drops binding).
          return await (cmdHandler as PluginCommand).call(plugin, _next, driver as ExternalDriver, ...args);
        }
        if (typeof plugin.handle !== 'function') {
          throw new Error(`Plugin ${plugin.name} cannot handle command '${cmd}'`);
        }
        return await plugin.handle(_next, driver as ExternalDriver, cmd, ...args);
      })(next);
    }

    return next;
  }

  /** After a command with plugins, logs which handlers ran vs. were skipped (debugging aid). */
  logPluginHandlerReport(
    plugins: Plugin[],
    {cmd, cmdHandledBy}: {cmd: string; cmdHandledBy: Record<string, boolean>},
  ): void {
    if (!plugins.length) {
      return;
    }

    // at the end of the day, we have an object representing which plugins ended up getting
    // their code run as part of handling this command. Because plugins can choose *not* to
    // pass control to other plugins or to the default driver behavior, this is information
    // which is probably useful to the user (especially in situations where plugins might not
    // interact well together, and it would be hard to debug otherwise without this kind of
    // message).
    const didHandle = Object.keys(cmdHandledBy).filter((k) => cmdHandledBy[k]);
    const didntHandle = Object.keys(cmdHandledBy).filter((k) => !cmdHandledBy[k]);
    if (didntHandle.length > 0) {
      this.log.info(
        `Command '${cmd}' was *not* handled by the following behaviours or plugins, even ` +
          `though they were registered to handle it: ${JSON.stringify(didntHandle)}. The ` +
          `command *was* handled by these: ${JSON.stringify(didHandle)}.`,
      );
    }
  }

  /** Runs the wrapped plugin chain and merges the result into a `SessionHandlerResult` shape. */
  async executeWrappedCommand(wrappedCmd: () => Promise<unknown>): Promise<SessionHandlerResult<unknown>> {
    let cmdRes: unknown;
    const res: SessionHandlerResult<unknown> = {};
    try {
      // At this point, `wrappedCmd` defines a whole sequence of plugin handlers, culminating in
      // our default handler. Whatever it returns is what we're going to want to send back to the
      // user.
      cmdRes = await wrappedCmd();
    } catch (error) {
      return markResponseEnvelope({
        error: error instanceof Error ? error : new Error(String(error)),
        protocol: PROTOCOLS.W3C,
      });
    }

    // A marked envelope or a returned Error is passed through. `{protocol: 'W3C', value}` is data.
    if (isProtocolResponseEnvelope(cmdRes)) {
      Object.assign(res, cmdRes);
    } else {
      res.value = cmdRes;
      res.protocol = PROTOCOLS.W3C;
    }
    return markResponseEnvelope(res);
  }

  /** Whether the inner session driver is actively proxying for this session id. */
  override proxyActive(sessionId: string): boolean {
    const dstSession = this.sessions[sessionId];
    return typeof dstSession?.proxyActive === 'function' && dstSession.proxyActive(sessionId);
  }

  /** URL patterns the session driver does not want proxied; empty if no session or no list. */
  override getProxyAvoidList(sessionId: string): RouteMatcher[] {
    const dstSession = this.sessions[sessionId];
    return typeof dstSession?.getProxyAvoidList === 'function' ? dstSession.getProxyAvoidList() : [];
  }

  /** Whether the session driver supports proxying for this session. */
  override canProxy(sessionId: string): boolean {
    const dstSession = this.sessions[sessionId];
    return typeof dstSession?.canProxy === 'function' && dstSession.canProxy(sessionId);
  }

  private assertNotShuttingDown(): void {
    if (this._isShuttingDown) {
      throw makeShuttingDownError();
    }
  }

  private trackSessionStart(driver: ExternalDriver): SessionStart {
    const sessionStart: SessionStart = {
      driver,
      finished: Promise.withResolvers(),
      abandoned: Promise.withResolvers(),
    };
    this.sessionStarts.add(sessionStart);
    return sessionStart;
  }

  /**
   * Lets the sessions that are still starting complete their start, because only then their drivers
   * can end everything they have started. The last part of the shutdown timeout is left to end the
   * drivers that are not ready by then.
   */
  private async endStartingSessions(reason?: string): Promise<void> {
    if (!this.sessionStarts.size) {
      return;
    }

    const startTimeoutMs = Math.max(this.args.shutdownTimeout - START_TEARDOWN_TIMEOUT_MS, 0);
    this.log.info(
      `Waiting up to ${startTimeoutMs}ms for ${util.pluralize('session', this.sessionStarts.size, true)} ` +
        `to finish starting`,
    );
    await waitAtMost(startTimeoutMs, Promise.all([...this.sessionStarts].map(({finished}) => finished.promise)));

    const lateStarts = [...this.sessionStarts];
    const teardowns = lateStarts.map((sessionStart) => this.endLateStart(sessionStart, reason));
    await waitAtMost(START_TEARDOWN_TIMEOUT_MS, Promise.all(teardowns));
    for (const {abandoned} of lateStarts) {
      abandoned.resolve();
    }
  }

  private async endLateStart(sessionStart: SessionStart, reason?: string): Promise<void> {
    sessionStart.teardown ??= this.settleTeardowns([
      sessionStart.driver.startUnexpectedShutdown(reason ? new Error(reason) : undefined),
    ]);
    await sessionStart.teardown;
    await sessionStart.finished.promise;
  }

  private async settleTeardowns(teardowns: Promise<unknown>[]): Promise<void> {
    for (const result of await Promise.allSettled(teardowns)) {
      if (result.status === 'rejected') {
        this.log.debug(result.reason);
      }
    }
  }

  /**
   * Cleans up a session that could not be created. A driver that has completed its start while the
   * server was ending it must be ended again, but not before the first teardown is over.
   */
  private async cleanupLateSession({teardown}: SessionStart, sessionId: string): Promise<void> {
    await teardown;
    await this.cleanupFailedSession(sessionId);
  }

  private async cleanupFailedSession(sessionId: string): Promise<void> {
    try {
      // Stop the idle timer even if the driver's deleteSession fails before clearing it.
      try {
        await this.sessions[sessionId]?.clearNewCommandTimeout();
      } finally {
        await this.deleteSession(sessionId);
      }
    } catch (cleanupError) {
      const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      this.log.warn(`Could not clean up failed session ${sessionId}: ${message}`);
    }
  }

  private deleteLinkedSessionObjects(sessionId: string): void {
    delete this.sessions[sessionId];
    delete this.sessionPlugins[sessionId];
    delete this.sessionIpcs[sessionId];
  }

  private createSessionTracker() {
    const createdSessionIds = new Set<string>();
    let settled = false;

    const cleanupIfRegistered = async (id: string) => {
      if (this.sessionExists(id)) {
        await this.cleanupFailedSession(id);
      }
    };

    return {
      wrap: (next: () => Promise<unknown>) => async () => {
        const result = (await next()) as SessionHandlerCreateResult;
        const id = result.value?.[0];
        if (id) {
          if (settled) {
            // An unawaited next() may finish after the client has received a response.
            await cleanupIfRegistered(id);
          } else {
            createdSessionIds.add(id);
          }
        }
        return result;
      },
      settle: async (returnedId: string | undefined) => {
        settled = true;
        // A retry may create several sessions, but only one is returned to the client.
        for (const id of createdSessionIds) {
          if (id !== returnedId) {
            await cleanupIfRegistered(id);
          }
        }
      },
    };
  }
}

/**
 * Thrown when Appium tried to proxy a command using a driver's `proxyCommand` method but the
 * method did not exist
 */
export class NoDriverProxyCommandError extends Error {
  readonly code = 'APPIUMERR_NO_DRIVER_PROXYCOMMAND';

  constructor() {
    super(
      `The default behavior for this command was to proxy, but the driver ` +
        `did not have the 'proxyCommand' method defined. To fully support ` +
        `plugins, drivers should have 'proxyCommand' set to a jwpProxy object's ` +
        `'command()' method, in addition to the normal 'proxyReqRes'`,
    );
  }
}

async function waitAtMost(timeoutMs: number, promise: Promise<unknown>): Promise<void> {
  const timeout = Promise.withResolvers<void>();
  const timer = setTimeout(timeout.resolve, timeoutMs);
  await Promise.race([promise, timeout.promise]);
  clearTimeout(timer);
}

function makeShuttingDownError(): Error {
  return new errors.SessionNotCreatedError('The server is shutting down');
}

// to handle a given command, a plugin should either implement that command as a plugin
// instance method or it should implement a generic 'handle' method
function canHandleCmd(plugin: Plugin, cmd: string): boolean {
  const pluginMethod = (plugin as Plugin & Record<string, unknown>)[cmd];
  return typeof pluginMethod === 'function' || typeof plugin.handle === 'function';
}

/** True if `cmd` should run on the umbrella driver instead of only on the session’s inner driver. */
function isAppiumDriverCommand(cmd: string): boolean {
  return (
    !isSessionCommand(cmd) ||
    [DELETE_SESSION_COMMAND, LIST_DRIVER_COMMANDS_COMMAND, LIST_DRIVER_EXTENSIONS_COMMAND].includes(cmd)
  );
}
