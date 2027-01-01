import assert from 'node:assert/strict';
import {describe, it, before, after} from 'node:test';

import {fs, tempDir} from '@appium/support';

import {stripColorCodes} from '../../lib/logsink.js';
import {
  type AppiumRunError,
  formatAppiumArgErrorOutput,
  readAppiumArgErrorFixture,
  runAppiumRaw,
  SERVER_START_TEST_TIMEOUT_MS,
  startAppiumServer,
} from './e2e-helpers.js';

// An unexpectedly accepted argument may start a server; bound the child process lifetime.
const INVALID_ARGUMENT_EXEC_OPTS = {timeout: 30000, killSignal: 'SIGKILL'} as const;

/** Require a non-zero exit and a diagnostic identifying the rejected argument and value. */
function assertArgumentError(
  result: {stdout: string; stderr: string} | AppiumRunError,
  errorFragment: string,
  value: string,
): string {
  assert.ok(result instanceof Error, 'invalid argument must reject');
  assert.ok(
    typeof result.code === 'number' && result.code > 0,
    `expected a positive exit code: ${result.originalMessage}`,
  );
  const diagnostic = stripColorCodes(result.stderr);
  const errorStart = diagnostic.indexOf(errorFragment);
  assert.ok(errorStart >= 0, `expected diagnostic containing ${errorFragment}`);
  // The numeric argument diagnostic renders its rejected value in a multiline code frame.
  assert.ok(diagnostic.slice(errorStart + errorFragment.length).includes(value), `expected rejected value ${value}`);
  return result.stderr;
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
      it('should not throw an ENAMETOOLONG exception', {timeout: SERVER_START_TEST_TIMEOUT_MS}, async function () {
        const capsArg = JSON.stringify({
          'appium:platformName': 'ANDROID',
          'appium:platformVersion': '11',
          'appium:deviceName':
            'Spicy jalapeno bacon ipsum dolor amet deserunt tempor pork belly aliqua drumstick, occaecat dolor venison et labore. Rump meatball pork chop tail. Consequat adipisicing kielbasa occaecat laborum pig. Qui pork chop chicken nostrud boudin fugiat. Proident ut culpa, chuck nulla sunt pastrami ut tri-tip. Buffalo dolore adipisicing, labore venison elit beef fatback kevin burgdoggen tail pancetta filet mignon. Dolor turducken rump, anim kevin sunt exercitation ham filet mignon beef ribs ad officia eiusmod id cillum.',
        });

        const server = await startAppiumServer(
          appiumHome,
          [
            '-pa=/wd/hub',
            '--session-override',
            '--local-timezone',
            '--relaxed-security',
            `--default-capabilities=${capsArg}`,
          ],
          {basePath: '/wd/hub'},
        );
        await server.stop();
      });
    });
  });

  describe('when the user provides an string where a number was expected', function () {
    describe('when color output is supported', function () {
      it('should output a fancy error message', async function () {
        const result = await runAppiumRaw(appiumHome, ['--port=sheep'], {
          ...INVALID_ARGUMENT_EXEC_OPTS,
          env: {FORCE_COLOR: '1'},
        });
        const actual = assertArgumentError(result, 'argument --port/-p:', 'sheep');
        assert.notStrictEqual(stripColorCodes(actual), actual);
      });
    });

    describe('when color output is unsupported', function () {
      it('should output a colorless yet fancy error message', async function () {
        const result = await runAppiumRaw(appiumHome, ['--port=sheep'], INVALID_ARGUMENT_EXEC_OPTS);
        const actual = assertArgumentError(result, 'argument --port/-p:', 'sheep');
        assert.strictEqual(stripColorCodes(actual), actual);
      });
    });
  });

  describe('when the user provides a value for a boolean argument', function () {
    it('should output a basic error message', async function () {
      const [runResult, expected] = await Promise.all([
        runAppiumRaw(appiumHome, ['--relaxed-security=sheep'], INVALID_ARGUMENT_EXEC_OPTS),
        readAppiumArgErrorFixture('cli/cli-error-output-boolean.txt'),
      ]);
      const actual = assertArgumentError(runResult, 'argument --relaxed-security:', 'sheep');
      assert.strictEqual(formatAppiumArgErrorOutput(actual), expected);
    });
  });

  describe('when the user provides an unknown argument', function () {
    it('should output a basic error message', async function () {
      const [runResult, expected] = await Promise.all([
        runAppiumRaw(appiumHome, ['--pigs=sheep'], INVALID_ARGUMENT_EXEC_OPTS),
        readAppiumArgErrorFixture('cli/cli-error-output-unknown.txt'),
      ]);
      const actual = assertArgumentError(runResult, 'Unrecognized arguments: --pigs=', 'sheep');
      assert.strictEqual(formatAppiumArgErrorOutput(actual), expected);
    });
  });

  describe('when the user provides an unknown argument with --allow-unknown-args', function () {
    it(
      'should tolerate the unknown argument and start the server',
      {timeout: SERVER_START_TEST_TIMEOUT_MS},
      async function () {
        // Unlike the unknown-argument case above, `--allow-unknown-args` must not abort parsing:
        // the unrecognized flag is ignored and the server starts listening.
        const server = await startAppiumServer(appiumHome, ['--pigs=sheep', '--allow-unknown-args']);
        await server.stop();
      },
    );
  });
});
