import type {ServerOpts} from '@appium/http-server';
import type {AppiumServer} from '@appium/types';
import type {CliCommand, CliCommandServer} from 'appium/types/index.js';

import {setDriverMatcher} from '../extension/driver-matcher.js';
import {getActivePlugins, loadActiveDrivers} from '../extension/index.js';
import {log as logger} from '../logger.js';
import type {Startup} from './appium-initializer.js';
import type {ServerInitData} from './init-types.js';
import {buildServerOpts, createAppiumServer, logStartupInfo} from './main-helpers.js';

const MAX_SERVER_PROCESS_LISTENERS = 100;

/**
 * Starts the Appium HTTP server after {@link AppiumInitializer.init}: loads drivers/plugins, binds, signals.
 */
export class AppiumMainRunner {
  /**
   * For server init: builds listeners and returns the server.
   * Commands that finish during initialization have no runner options.
   */
  async run<Cmd extends CliCommand = CliCommandServer>({
    result,
    runner,
  }: Startup<Cmd>): Promise<Cmd extends CliCommandServer ? AppiumServer : void> {
    if (!runner) {
      return undefined as Cmd extends CliCommandServer ? AppiumServer : void;
    }

    const {appiumDriver, driverConfig, pluginConfig, parsedArgs, appiumHome} = result as ServerInitData;
    const {appiumHomeSourceName, driverEntries} = runner;
    const pluginClasses = await getActivePlugins(
      pluginConfig,
      parsedArgs.pluginsImportChunkSize,
      parsedArgs.usePlugins,
    );
    for (const [pluginClass, name] of pluginClasses) {
      appiumDriver.pluginClasses.set(pluginClass, name);
    }

    await logStartupInfo(parsedArgs);

    appiumDriver.configureGlobalFeatures();
    // the rules are enforced by the shared app download helper of every driver
    appiumDriver.helpers.setAppUrlRules(parsedArgs.appUrlRules);

    logger.debug(`The ${appiumHomeSourceName}: ${appiumHome}`);

    const drivers = await loadActiveDrivers(driverConfig, parsedArgs.driversImportChunkSize, driverEntries);
    setDriverMatcher(appiumDriver, drivers.matcher);
    const {serverOpts, normalizedBasePath} = buildServerOpts(
      appiumDriver,
      parsedArgs,
      drivers.classes,
      pluginClasses,
      drivers.hookNames,
    );

    const server = await this.startHttpServer(serverOpts, appiumDriver, normalizedBasePath);
    if (!server) {
      return undefined as Cmd extends CliCommandServer ? AppiumServer : void;
    }

    this.warnIfCorsEnabled(serverOpts);
    appiumDriver.server = server;

    this.attachSignalHandlers(appiumDriver, server);

    drivers.print();
    pluginConfig.print([...pluginClasses.values()]);

    return server as Cmd extends CliCommandServer ? AppiumServer : void;
  }

  private async startHttpServer(
    serverOpts: ServerOpts,
    appiumDriver: ServerInitData['appiumDriver'],
    normalizedBasePath: string,
  ): Promise<AppiumServer | undefined> {
    try {
      return await createAppiumServer(serverOpts, appiumDriver, normalizedBasePath);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      logger.error(
        `Could not configure Appium server. It's possible that a driver or plugin tried ` +
          `to update the server and failed. Original error: ${message}`,
      );
      logger.debug(stack);
      process.exit(1);
      return undefined;
    }
  }

  private warnIfCorsEnabled(serverOpts: ServerOpts): void {
    if (serverOpts.allowCors) {
      logger.warn(
        'You have enabled CORS requests from any host. Be careful not ' +
          'to visit sites which could maliciously try to start Appium ' +
          'sessions on your machine',
      );
    }
  }

  private attachSignalHandlers(appiumDriver: ServerInitData['appiumDriver'], server: AppiumServer): void {
    process.setMaxListeners(MAX_SERVER_PROCESS_LISTENERS);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, async function onSignal() {
        logger.info(`Received ${signal} - shutting down`);
        try {
          await appiumDriver.shutdown(`The process has received ${signal} signal`);
          await server.close();
          process.exit(0);
        } catch (e: unknown) {
          logger.warn(e);
          process.exit(1);
        }
      });
    }
  }
}
