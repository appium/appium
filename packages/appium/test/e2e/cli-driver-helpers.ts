import assert from 'node:assert/strict';
import path from 'node:path';
import {after, before} from 'node:test';

import {fs, tempDir} from '@appium/support';
import type {DriverType} from '@appium/types';
import type {ExtRecord} from 'appium/types/index.js';

import {
  DRIVER_TYPE,
  EXT_SUBCOMMAND_DOCTOR as DOCTOR,
  EXT_SUBCOMMAND_INSTALL as INSTALL,
  EXT_SUBCOMMAND_LIST as LIST,
  EXT_SUBCOMMAND_RUN as RUN,
  EXT_SUBCOMMAND_UNINSTALL as UNINSTALL,
} from '../../lib/constants.js';
import {resolveFixture} from '../helpers.js';
import {runAppiumJsonWithEnv} from './e2e-helpers.js';

export const TEST_DRIVER_DIR = path.dirname(resolveFixture('test-driver/package.json'));

export const TEST_DRIVER_INVALID_PEERS_DIR = path.dirname(resolveFixture('test-driver-invalid-peer-dep/package.json'));

export interface ExtensionListResult {
  [key: string]: {
    installed?: boolean;
    pkgName?: string;
    repositoryUrl?: string;
    [k: string]: unknown;
  };
}

/**
 * Asserts that every key/value pair in `expected` is present (via deep equality) on `actual`,
 * mirroring chai's `expect(actual).to.deep.include(expected)` semantics for objects.
 */
export function assertDeepInclude(actual: unknown, expected: unknown): void {
  for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
    assert.deepStrictEqual((actual as Record<string, unknown>)[key], value);
  }
}

/**
 * Asserts that every key/value pair in `expected` is present (via strict equality) on `actual`,
 * mirroring chai's `expect(actual).to.include(expected)` semantics for objects.
 */
export function assertInclude(actual: unknown, expected: unknown): void {
  for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
    assert.strictEqual((actual as Record<string, unknown>)[key], value);
  }
}

export interface DriverCli {
  appiumHome: string;
  runList: (args?: string[]) => Promise<ExtensionListResult>;
  runRun: (args: string[]) => Promise<{output: string; error?: string}>;
  runInstall: (args: string[]) => Promise<ExtRecord<DriverType>>;
  runUninstall: (args: string[]) => Promise<ExtRecord<DriverType>>;
  runDoctor: (args: string[]) => Promise<number>;
  resetAppiumHome: () => Promise<void>;
}

/**
 * Registers hooks that create a fresh APPIUM_HOME and CLI runners for the enclosing suite.
 * Each CLI call reads env by reference. If a before hook supplies values later,
 * populate the original object with Object.assign instead of replacing it.
 */
export function useDriverCli(env?: Record<string, string>): DriverCli {
  const cli = {} as DriverCli;
  cli.resetAppiumHome = async () => {
    await fs.rimraf(cli.appiumHome);
    await fs.mkdirp(cli.appiumHome);
  };

  before(async function () {
    cli.appiumHome = await tempDir.openDir();
    const run = (args: string[]) => runAppiumJsonWithEnv(cli.appiumHome, args, env);
    cli.runInstall = (args) => run([DRIVER_TYPE, INSTALL, ...args]) as Promise<ExtRecord<DriverType>>;
    cli.runUninstall = (args) => run([DRIVER_TYPE, UNINSTALL, ...args]) as Promise<ExtRecord<DriverType>>;
    cli.runList = async (args = []) => run([DRIVER_TYPE, LIST, ...args]) as Promise<ExtensionListResult>;
    cli.runRun = (args) => run([DRIVER_TYPE, RUN, ...args]) as Promise<{output: string; error?: string}>;
    cli.runDoctor = async (args) => run([DRIVER_TYPE, DOCTOR, ...args]) as Promise<number>;
  });

  after(async function () {
    await fs.rimraf(cli.appiumHome);
  });

  return cli;
}
