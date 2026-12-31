import path from 'node:path';

/**
 * Helper functions for E2E tests to spawn an `appium` subprocess.
 */
import {console as supportConsole, fs, net} from '@appium/support';
import type {DriverType, PluginType} from '@appium/types';
import type {CliExtensionSubcommand, ExtRecord} from 'appium/types/index.js';
import {waitForCondition} from 'asyncbox';
import {exec, SubProcess} from 'teen_process';
import type {ExecError} from 'teen_process';

import {APPIUM_VER} from '../../lib/helpers/build.js';
import {APPIUM_ROOT, resolveFixture, TEST_HOST} from '../helpers.js';

export const EXECUTABLE = path.join(APPIUM_ROOT, 'build', 'lib', 'main.js');

/**
 * How long {@linkcode startAppiumServer} waits for the server's `/status` endpoint to answer.
 */
export const SERVER_START_TIMEOUT_MS = 20000;

/**
 * Timeout for a test that starts and stops one server: {@linkcode SERVER_START_TIMEOUT_MS}, plus up to
 * 10 s for `SIGTERM` and 10 s for the `SIGKILL` fallback when stopping, plus 20 s of slack.
 */
export const SERVER_START_TEST_TIMEOUT_MS = SERVER_START_TIMEOUT_MS + 40000;

const STATUS_REQUEST_TIMEOUT_MS = 1000;
const STATUS_POLL_INTERVAL_MS = 250;

export const log = new supportConsole.CliConsole();

export type CliArgs = string[];

export type CliExtArgs<ExtSubcommand extends CliExtensionSubcommand = CliExtensionSubcommand> = [
  DriverType | PluginType,
  ExtSubcommand,
  ...string[],
];

export interface AppiumRunErrorProps {
  originalMessage: string;
  message: string;
  command: string;
  env: Record<string, string | undefined> | undefined;
  cwd: string;
}

export type AppiumRunError = Error & AppiumRunErrorProps & ExecError & {stdout: string; stderr: string};

/**
 * Writes a project manifest depending on `appium` into `appiumHome`.
 * The dependency is an empty local package, as installing the published one takes minutes on Windows.
 */
export async function writeAppiumDependentPackageJson(appiumHome: string): Promise<string> {
  const stubDir = path.join(appiumHome, 'appium-stub');
  await fs.mkdirp(stubDir);
  await fs.writeFile(path.join(stubDir, 'package.json'), JSON.stringify({name: 'appium', version: APPIUM_VER}));
  const pkgPath = path.join(appiumHome, 'package.json');
  await fs.writeFile(
    pkgPath,
    JSON.stringify({name: 'my-project', devDependencies: {appium: `file:${stubDir.replaceAll('\\', '/')}`}}),
  );
  return pkgPath;
}

function curry2<A, B, R>(
  fn: (a: A, b: B) => R,
): {
  (a: A): (b: B) => R;
  (a: A, b: B): R;
} {
  function curried(a: A, b?: B): R | ((b2: B) => R) {
    if (arguments.length >= 2) {
      return fn(a, b as B);
    }
    return (b2: B) => fn(a, b2);
  }
  return curried as {
    (a: A): (b: B) => R;
    (a: A, b: B): R;
  };
}

function curry3<A, B, C, R>(
  fn: (a: A, b: B, c: C) => R,
): {
  (a: A): (b: B) => (c: C) => R;
  (a: A, b: B): (c: C) => R;
  (a: A, b: B, c: C): R;
} {
  function curried(a: A, b?: B, c?: C): unknown {
    if (arguments.length >= 3) {
      return fn(a, b as B, c as C);
    }
    if (arguments.length === 2) {
      return (c2: C) => fn(a, b as B, c2);
    }
    return (b2: B) => (c2: C) => fn(a, b2, c2);
  }
  return curried as {
    (a: A): (b: B) => (c: C) => R;
    (a: A, b: B): (c: C) => R;
    (a: A, b: B, c: C): R;
  };
}

interface AppiumRunOptions {
  env?: Record<string, string>;
  FORCE_COLOR?: string;
  timeout?: number;
  killSignal?: NodeJS.Signals;
}

async function run(
  appiumHome: string,
  args: CliExtArgs | CliArgs,
  opts: AppiumRunOptions = {},
): Promise<{stdout: string; stderr: string}> {
  const cwd = APPIUM_ROOT;
  const env: Record<string, string | undefined> = {...opts.env};
  env.APPIUM_HOME ??= appiumHome;
  env.PATH ??= process.env.PATH;
  try {
    const fullArgs = [...process.execArgv, '--', EXECUTABLE, ...args];
    if (process.env._FORCE_LOGS) {
      log.debug('APPIUM_HOME: %s', env.APPIUM_HOME);
      log.debug(`Running: ${process.execPath} ${fullArgs.join(' ')}`);
    }
    const retval = await exec(process.execPath, fullArgs, {...opts, cwd, env});
    const strip = (s: string) => (opts.env?.FORCE_COLOR ? s : supportConsole.stripColors(s));
    return {
      stdout: strip(retval.stdout),
      stderr: strip(retval.stderr),
    };
  } catch (err) {
    // oxlint-disable-next-line typescript/no-useless-default-assignment -- the process may fail before teen_process adds the streams
    const {stdout = '', stderr = ''} = err as ExecError;
    const execErr = err as ExecError;
    const baseErr = err instanceof Error ? err : new Error(String(err));
    const runErr = Object.assign(baseErr, {
      originalMessage: baseErr.message,
      message: `${stdout.trim()}\n\n${stderr.trim()}`,
      command: `${process.execPath} ${EXECUTABLE} ${args.join(' ')}`,
      env,
      cwd,
      stdout,
      stderr,
      // Keep signal termination and timeouts distinct from a non-zero exit.
      code: execErr.code ?? null,
    }) as unknown as AppiumRunError;
    throw runErr;
  }
}

async function _runAppium(appiumHome: string, args: CliExtArgs | CliArgs): Promise<string> {
  const {stdout} = await run(appiumHome, args);
  return stdout;
}

export const runAppium = curry2(_runAppium);

async function _runAppiumRaw(
  appiumHome: string,
  args: CliExtArgs | CliArgs,
  opts: AppiumRunOptions,
): Promise<{stdout: string; stderr: string} | AppiumRunError> {
  try {
    return await run(appiumHome, args, opts);
  } catch (err) {
    return err as AppiumRunError;
  }
}

export const runAppiumRaw = curry3(_runAppiumRaw);

type RunAppiumJsonCurried = {
  (appiumHome: string): (args: CliExtArgs | CliArgs) => Promise<unknown>;
  (appiumHome: string, args: CliExtArgs | CliArgs): Promise<unknown>;
};

/** Runs the JSON CLI with optional environment overrides for the child process. */
export async function runAppiumJsonWithEnv(
  appiumHome: string,
  args: CliExtArgs | CliArgs,
  env?: Record<string, string>,
): Promise<unknown> {
  const a = args.includes('--json') ? args : ([...args, '--json'] as CliExtArgs | CliArgs);
  const {stdout} = await run(appiumHome, a, {env});
  try {
    return JSON.parse(stdout);
  } catch (err) {
    (err as Error).message = `Error parsing JSON. Contents of STDOUT: ${stdout}`;
    throw err;
  }
}
export const runAppiumJson: RunAppiumJsonCurried = curry2(runAppiumJsonWithEnv) as RunAppiumJsonCurried;

/**
 * Populate an empty Appium home with workspace extensions for tests of discovery,
 * without invoking the installer or resolving packages over the network.
 */
export async function linkExtensions(appiumHome: string, packageDirs: string[]): Promise<void> {
  const dependencies: Record<string, string> = {};
  for (const dir of packageDirs) {
    const {name, version}: {name: string; version: string} = JSON.parse(
      await fs.readFile(path.join(dir, 'package.json'), 'utf8'),
    );
    const link = path.join(appiumHome, 'node_modules', name);
    await fs.mkdirp(path.dirname(link));
    await fs.symlink(dir, link, 'junction');
    dependencies[name] = version;
  }
  await fs.writeFile(path.join(appiumHome, 'package.json'), JSON.stringify({name: 'test-home', dependencies}));
}

export async function installLocalExtension<ExtType extends DriverType | PluginType>(
  appiumHome: string,
  type: ExtType,
  pathToExtension: string,
): Promise<ExtRecord<ExtType>> {
  return runAppiumJson(appiumHome, [type, 'install', '--source', 'local', pathToExtension]) as Promise<
    ExtRecord<ExtType>
  >;
}

export async function readAppiumArgErrorFixture(name: string): Promise<string> {
  const filepath = resolveFixture(name);
  const body = await fs.readFile(filepath, 'utf8');
  return formatAppiumArgErrorOutput(body);
}

export function formatAppiumArgErrorOutput(stderr: string): string {
  return stderr.replace(/^[\s\S]+\n\n([\s\S]+)/, '$1').trim() + '\n';
}

export interface AppiumServer {
  /**
   * Base URL of the server, including the base path (e.g. `http://127.0.0.1:4723/wd/hub`)
   */
  url: string;
  /**
   * Stops the server. Best-effort: it never rejects, so it cannot hide a test failure.
   */
  stop: () => Promise<void>;
}

/**
 * Starts the server as a child process (`main.js <args> --port <free port>`) and resolves once its
 * `/status` endpoint answers.
 *
 * Rejects if the process exits first or `/status` does not answer within
 * {@linkcode SERVER_START_TIMEOUT_MS}; the error includes the output so far, and the process is stopped.
 */
export async function startAppiumServer(
  appiumHome: string,
  args: CliArgs,
  opts: {basePath?: string} = {},
): Promise<AppiumServer> {
  // a fresh port per start (not the cached getTestPort()), so a server left over from an
  // earlier start can never answer /status for this one
  const port = await net.getFreePort();
  const url = `http://${TEST_HOST}:${port}${opts.basePath ?? ''}`;
  const statusUrl = `${url}/status`;
  const proc = new SubProcess(process.execPath, [EXECUTABLE, ...args, '--port', String(port)], {
    env: {APPIUM_HOME: appiumHome, PATH: process.env.PATH},
    cwd: APPIUM_ROOT,
  });
  let output = '';
  const onOutput = (stdout: string, stderr: string) => {
    output += `${stdout}${stderr}`;
  };
  let exitError: Error | undefined;
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exitError = new Error(`appium exited (code: ${code}, signal: ${signal}) before ${statusUrl} answered`);
  };
  proc.on('output', onOutput);
  proc.once('exit', onExit);
  try {
    await proc.start(0);
    await waitForCondition(
      async () => {
        if (exitError) {
          throw exitError;
        }
        return isStatusOk(statusUrl);
      },
      {
        waitMs: SERVER_START_TIMEOUT_MS,
        intervalMs: STATUS_POLL_INTERVAL_MS,
        error: `${statusUrl} did not answer within ${SERVER_START_TIMEOUT_MS}ms`,
      },
    );
  } catch (err) {
    await stopProcess(proc);
    throw new Error(`${(err as Error).message}\nOutput so far:\n${output}`, {cause: err});
  } finally {
    proc.off('output', onOutput);
    proc.off('exit', onExit);
  }
  return {url, stop: () => stopProcess(proc)};
}

async function isStatusOk(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {signal: AbortSignal.timeout(STATUS_REQUEST_TIMEOUT_MS)});
    return res.ok;
  } catch {
    // not listening yet
    return false;
  }
}

/**
 * Stops the process with `SIGTERM`, falling back to `SIGKILL`. Never rejects.
 */
async function stopProcess(proc: SubProcess): Promise<void> {
  if (!proc.isRunning) {
    return;
  }
  await proc
    .stop()
    .catch(() => (proc.isRunning ? proc.stop('SIGKILL') : undefined))
    .catch(() => {});
}
