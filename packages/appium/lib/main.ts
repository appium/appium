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
  const {result} = await withNewSchema(() => new AppiumInitializer().init<Cmd, SubCmd>(args));
  return result;
}

/**
 * Initializes Appium's config. Starts server if appropriate and resolves the
 * server instance if so; otherwise resolves with `undefined`.
 * `useDrivers` accepts installed names or `{driver, packageJson}` entries
 * pairing an imported class or module namespace with its driver manifest.
 * A list of names selects hooks and routes while sessions can still match any
 * installed driver. Including an imported driver limits sessions to this list.
 * An explicit list (including an empty one) takes precedence over the config file.
 */
export async function main<
  Cmd extends CliCommand = CliCommandServer,
  SubCmd extends CliExtensionSubcommand | CliCommandSetupSubcommand | void = void,
>(args?: MainArgs<Cmd, SubCmd>): Promise<Cmd extends CliCommandServer ? AppiumServer : void> {
  return withNewSchema(async () => {
    const startup = await new AppiumInitializer().init<Cmd, SubCmd>(args);
    return mainRunner.run<Cmd>(startup);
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
