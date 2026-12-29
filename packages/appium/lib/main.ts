#!/usr/bin/env node

import './logsink.js'; // must run first: global npmlog / log sink setup (see logsink module)
import './logger.js'; // load Appium logger immediately after logsink (order matters for log wiring)
import type {AppiumServer} from '@appium/types';
import type {
  Args,
  CliCommand,
  CliCommandServer,
  CliCommandSetupSubcommand,
  CliExtensionSubcommand,
  MainArgs,
} from 'appium/types/index.js';

import {AppiumInitializer} from './bootstrap/appium-initializer.js';
import {AppiumMainRunner} from './bootstrap/appium-main-runner.js';
import {readConfigFile as readConfig} from './bootstrap/config-file.js';
import type {ExtCommandInitResult, InitResult, ServerInitData} from './bootstrap/init-types.js';
import {
  finalizeSchema as finalize,
  forStandaloneSchema,
  getSchema as lookup,
  validate as validateConfig,
  withNewSchema,
} from './schema/schema.js';
import {resolveAppiumHome as resolveAppiumHomeUtil} from './utils/index.js';

const mainRunner = new AppiumMainRunner();

/**
 * Initializes Appium, but does not start the server.
 *
 * Each call builds its own configuration schema. Standalone schema helpers retain
 * the first finalized schema, even after another server starts in the same process.
 *
 * If `args` contains a non-empty `subcommand` which is not `server`, this function will return an empty object.
 */
export async function init<
  Cmd extends CliCommand = CliCommandServer,
  SubCmd extends CliExtensionSubcommand | CliCommandSetupSubcommand | void = void,
>(args?: Args<Cmd, SubCmd>): Promise<InitResult<Cmd>> {
  return withNewSchema(() => new AppiumInitializer().init(args));
}

/**
 * Initializes Appium's config. Starts server if appropriate and resolves the
 * server instance if so; otherwise resolves with `undefined`.
 */
export async function main<
  Cmd extends CliCommand = CliCommandServer,
  SubCmd extends CliExtensionSubcommand | CliCommandSetupSubcommand | void = void,
  const Drivers extends readonly (string | object)[] = NonNullable<MainArgs['useDrivers']>,
>(args?: MainArgs<Cmd, SubCmd, Drivers>): Promise<Cmd extends CliCommandServer ? AppiumServer : void> {
  const {initArgs, embeddedSelection} = splitUseDrivers<Cmd, SubCmd, Drivers>(args);
  return withNewSchema(async () => {
    const initResult = await new AppiumInitializer().init<Cmd, SubCmd>(initArgs);
    return mainRunner.run<Cmd, SubCmd>(initResult, initArgs, embeddedSelection);
  });
}

// NOTE: backwards compat for scripts referencing `build/lib/main.js` directly.
// The executable is `../index.js`, so that module will typically not match here.
if (import.meta.main) {
  void main();
}

// Re-export helpers from the same package so `import { … } from 'appium'` stays a supported
// programmatic API (this file is the package `types` entry). The monorepo does not import these
// from `'appium'`; consumers use local paths or `@appium/support`. Dropping them is semver-major.
/** Reads and validates a config file against the standalone schema. */
export const readConfigFile: typeof readConfig = forStandaloneSchema(readConfig);
/** Finalizes the standalone configuration schema. */
export const finalizeSchema: typeof finalize = forStandaloneSchema(finalize);
/** Returns the standalone schema for the requested ID. */
export const getSchema: typeof lookup = forStandaloneSchema(lookup);
/** Validates a value against the standalone schema. */
export const validate: typeof validateConfig = forStandaloneSchema(validateConfig);
export const resolveAppiumHome = resolveAppiumHomeUtil;

export type {ExtCommandInitResult, InitResult, ServerInitData};

function splitUseDrivers<
  Cmd extends CliCommand,
  SubCmd extends CliExtensionSubcommand | CliCommandSetupSubcommand | void,
  Drivers extends readonly (string | object)[],
>(args?: MainArgs<Cmd, SubCmd, Drivers>): {initArgs?: Args<Cmd, SubCmd>; embeddedSelection?: Drivers} {
  const initArgs = args as Args<Cmd, SubCmd> | undefined;
  if (!args || (args.subcommand && args.subcommand !== 'server')) {
    return {initArgs};
  }

  const {useDrivers} = args as {useDrivers?: Drivers};
  if (useDrivers?.length === 0) {
    // An empty programmatic selection lets the config file supply driver names.
    return {initArgs: {...args, useDrivers: undefined} as Args<Cmd, SubCmd>};
  }
  if (useDrivers?.some((entry) => typeof entry !== 'string')) {
    const installedOrResolvedDrivers = useDrivers.filter((entry) => typeof entry === 'string');
    return {
      initArgs: {...args, useDrivers: installedOrResolvedDrivers} as Args<Cmd, SubCmd>,
      embeddedSelection: useDrivers,
    };
  }
  return {initArgs};
}
