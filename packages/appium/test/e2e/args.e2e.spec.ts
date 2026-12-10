import assert from 'node:assert/strict';
import {describe, it, before, after} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';

import {fs, tempDir} from '@appium/support';
import {SubProcess} from 'teen_process';

import {stripColorCodes} from '../../lib/logsink.js';
import {APPIUM_ROOT, getTestPort, TEST_HOST} from '../helpers.js';
import {EXECUTABLE, formatAppiumArgErrorOutput, readAppiumArgErrorFixture, runAppiumRaw} from './e2e-helpers.js';

const SERVER_START_TIMEOUT_MS = 20000;
const STATUS_REQUEST_TIMEOUT_MS = 1000;
const STATUS_POLL_INTERVAL_MS = 250;

/**
 * Starts the server with the given args and resolves once its `/status` endpoint answers.
 * Rejects if the process exits first or the endpoint does not answer in time.
 */
async function assertServerStarts(appiumHome: string, args: string[], basePath = ''): Promise<void> {
  const port = await getTestPort();
  const statusUrl = `http://${TEST_HOST}:${port}${basePath}/status`;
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
    const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
    while (!(await isStatusOk(statusUrl))) {
      if (exitError) {
        throw exitError;
      }
      if (Date.now() >= deadline) {
        throw new Error(`${statusUrl} did not answer within ${SERVER_START_TIMEOUT_MS}ms`);
      }
      await sleep(STATUS_POLL_INTERVAL_MS);
    }
  } catch (err) {
    throw new Error(`${(err as Error).message}\nOutput so far:\n${output}`, {cause: err});
  } finally {
    proc.off('output', onOutput);
    proc.off('exit', onExit);
    if (proc.isRunning) {
      await proc.stop().catch(() => proc.stop('SIGKILL'));
    }
  }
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

describe('argument parsing', function () {
  let appiumHome: string;

  before(async function () {
    appiumHome = await tempDir.openDir();
  });

  after(async function () {
    await fs.rimraf(appiumHome);
  });

  describe('when the user provides a very long string for an arg accepting a blob or filename', function () {
    describe('when the very long string is a JSON blob', function () {
      it('should not throw an ENAMETOOLONG exception', {timeout: 60000}, async function () {
        const capsArg = JSON.stringify({
          'appium:platformName': 'ANDROID',
          'appium:platformVersion': '11',
          'appium:deviceName':
            'Spicy jalapeno bacon ipsum dolor amet deserunt tempor pork belly aliqua drumstick, occaecat dolor venison et labore. Rump meatball pork chop tail. Consequat adipisicing kielbasa occaecat laborum pig. Qui pork chop chicken nostrud boudin fugiat. Proident ut culpa, chuck nulla sunt pastrami ut tri-tip. Buffalo dolore adipisicing, labore venison elit beef fatback kevin burgdoggen tail pancetta filet mignon. Dolor turducken rump, anim kevin sunt exercitation ham filet mignon beef ribs ad officia eiusmod id cillum.',
        });

        await assertServerStarts(
          appiumHome,
          [
            '-pa=/wd/hub',
            '--session-override',
            '--local-timezone',
            '--relaxed-security',
            `--default-capabilities=${capsArg}`,
          ],
          '/wd/hub',
        );
      });
    });
  });

  describe('when the user provides an string where a number was expected', function () {
    describe('when color output is supported', function () {
      it('should output a fancy error message', async function () {
        const result = await runAppiumRaw(appiumHome, ['--port=sheep'], {
          env: {FORCE_COLOR: '1'},
        });
        const actual = 'stderr' in result ? result.stderr : '';
        assert.notStrictEqual(stripColorCodes(actual), actual);
      });
    });

    describe('when color output is unsupported', function () {
      it('should output a colorless yet fancy error message', async function () {
        const result = await runAppiumRaw(appiumHome, ['--port=sheep'], {});
        const actual = 'stderr' in result ? result.stderr : '';
        assert.strictEqual(stripColorCodes(actual), actual);
      });
    });
  });

  describe('when the user provides a value for a boolean argument', function () {
    it('should output a basic error message', async function () {
      const [runResult, expected] = await Promise.all([
        runAppiumRaw(appiumHome, ['--relaxed-security=sheep'], {}),
        readAppiumArgErrorFixture('cli/cli-error-output-boolean.txt'),
      ]);
      const actual = 'stderr' in runResult ? runResult.stderr : '';
      assert.strictEqual(formatAppiumArgErrorOutput(actual), expected);
    });
  });

  describe('when the user provides an unknown argument', function () {
    it('should output a basic error message', async function () {
      const [runResult, expected] = await Promise.all([
        runAppiumRaw(appiumHome, ['--pigs=sheep'], {}),
        readAppiumArgErrorFixture('cli/cli-error-output-unknown.txt'),
      ]);
      const actual = 'stderr' in runResult ? runResult.stderr : '';
      assert.strictEqual(formatAppiumArgErrorOutput(actual), expected);
    });
  });

  describe('when the user provides an unknown argument with --allow-unknown-args', function () {
    it('should tolerate the unknown argument and start the server', {timeout: 60000}, async function () {
      // Unlike the unknown-argument case above, `--allow-unknown-args` must not abort parsing:
      // the unrecognized flag is ignored and the server starts listening.
      await assertServerStarts(appiumHome, ['--pigs=sheep', '--allow-unknown-args']);
    });
  });
});
