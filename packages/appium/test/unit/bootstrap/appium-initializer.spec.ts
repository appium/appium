import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it, type TestContext} from 'node:test';

import {log as globalLog, type MessageObject} from '@appium/logger';

import {emitCliNumberCoercionWarnings} from '../../../lib/bootstrap/appium-initializer.js';
import {log} from '../../../lib/logger.js';
import {clear as clearLogSink} from '../../../lib/logsink.js';
import {init} from '../../../lib/main.js';

const TOKEN = '4723secret';

describe('bootstrap/appium-initializer', function () {
  let cliHome: string;
  let filtersPath: string;
  let badFiltersPath: string;

  before(async function () {
    cliHome = await mkdtemp(path.join(os.tmpdir(), 'appium-init-'));
    filtersPath = path.join(cliHome, 'filters.json');
    badFiltersPath = path.join(cliHome, 'bad-filters.json');
    await writeFile(filtersPath, JSON.stringify([{text: TOKEN, replacer: '***'}]));
    await writeFile(badFiltersPath, JSON.stringify([{pattern: '['}]));
  });

  after(async function () {
    await rm(cliHome, {recursive: true, force: true});
  });

  describe('showConfig', function () {
    it('should show config when a log filter is invalid and no number was coerced', async function (t) {
      t.mock.method(console, 'log', () => {});
      t.mock.method(console, 'dir', () => {});
      const appiumHome = await mkdtemp(path.join(os.tmpdir(), 'appium-show-config-'));
      try {
        await init({
          appiumHome,
          showConfig: true,
          logFilters: [{pattern: '['}],
        });
      } finally {
        await rm(appiumHome, {recursive: true, force: true});
      }
    });
  });

  describe('emitCliNumberCoercionWarnings', function () {
    it('should log each coerced value', function (t) {
      const warn = t.mock.method(log, 'warn');
      emitCliNumberCoercionWarnings([
        {value: '4723abc', flag: '--port', parsed: 4723},
        {value: '7abc', flag: '--plugin-blob-foo', parsed: 7},
      ]);
      assert.deepStrictEqual(
        warn.mock.calls.map((call) => call.arguments[0]),
        [`The value '4723abc' of --port was coerced to 4723`, `The value '7abc' of --plugin-blob-foo was coerced to 7`],
      );
    });

    it('should leave a value longer than 100 characters out of the warning', async function (t) {
      const warn = t.mock.method(log, 'warn');
      const value = `10-${'a'.repeat(92)}-private`;
      try {
        await log.unwrap().loadSecureValuesPreprocessingRules([{pattern: `(?<=The value ')${value}`}]);
        emitCliNumberCoercionWarnings([{value, flag: '--port', parsed: 10}]);
        assert.deepStrictEqual(warn.mock.calls[0].arguments, [`The value of --port was coerced to 10`]);
        assert.strictEqual(warn.mock.callCount(), 1);
      } finally {
        await log.unwrap().loadSecureValuesPreprocessingRules([]);
      }
    });

    it('should leave the value out when asked to', function (t) {
      const warn = t.mock.method(log, 'warn');
      emitCliNumberCoercionWarnings([{value: '4723abc', flag: '--port', parsed: 4723}], true);
      assert.deepStrictEqual(warn.mock.calls[0].arguments, [`The value of --port was coerced to 4723`]);
    });
  });

  describe('coercion warnings from the command line', function () {
    async function initFromArgv(t: TestContext, argv: string[]): Promise<string[]> {
      const previousArgv = process.argv;
      const previousHome = process.env.APPIUM_HOME;
      const savedLevel = globalLog.level;
      const savedStream = globalLog.stream;
      const savedErrorStream = globalLog.errorStream;
      const warnings: string[] = [];
      const onWarn = ({message}: MessageObject) => warnings.push(message);
      globalLog.on('log.warn', onWarn);
      process.argv = ['node', 'appium', ...argv];
      process.env.APPIUM_HOME = cliHome;
      t.mock.method(console, 'log', () => {});
      t.mock.method(console, 'dir', () => {});
      t.after(async () => {
        globalLog.off('log.warn', onWarn);
        process.argv = previousArgv;
        if (previousHome === undefined) {
          delete process.env.APPIUM_HOME;
        } else {
          process.env.APPIUM_HOME = previousHome;
        }
        clearLogSink();
        globalLog.level = savedLevel;
        globalLog.stream = savedStream;
        globalLog.errorStream = savedErrorStream;
        await log.unwrap().loadSecureValuesPreprocessingRules([]);
      });
      await init();
      return warnings;
    }

    it('should log a coerced port on the server path after the log filters load', async function (t) {
      const warnings = await initFromArgv(t, ['--port', TOKEN, '--log-filters', filtersPath, '--log-level', 'error']);
      assert.deepStrictEqual(warnings, [`The value '***' of --port was coerced to 4723`]);
    });

    it('should redact a coerced port in the show-config warning', async function (t) {
      const warnings = await initFromArgv(t, ['--show-config', '--port', TOKEN, '--log-filters', filtersPath]);
      assert.deepStrictEqual(warnings, [`The value '***' of --port was coerced to 4723`]);
    });

    it('should redact a coerced port in the show-debug-info warning', {timeout: 20000}, async function (t) {
      const warnings = await initFromArgv(t, ['--show-debug-info', '--port', TOKEN, '--log-filters', filtersPath]);
      assert.deepStrictEqual(warnings, [`The value '***' of --port was coerced to 4723`]);
    });

    it('should show config when a coerced port meets an invalid log filter', async function (t) {
      const warnings = await initFromArgv(t, ['--show-config', '--port', '4723abc', '--log-filters', badFiltersPath]);
      assert.deepStrictEqual(warnings, [
        'The log filtering rules could not be loaded',
        'The value of --port was coerced to 4723',
      ]);
    });

    it('should show debug info when a coerced port meets an invalid log filter', {timeout: 20000}, async function (t) {
      const messages: string[] = [];
      const onLog = ({message}: MessageObject) => messages.push(message);
      globalLog.on('log', onLog);
      t.after(() => globalLog.off('log', onLog));
      const warnings = await initFromArgv(t, ['--show-debug-info', '--port', TOKEN, '--log-filters', badFiltersPath]);
      assert.deepStrictEqual(warnings, [
        'The log filtering rules could not be loaded',
        'The value of --port was coerced to 4723',
      ]);
      assert.ok(!messages.some((message) => message.includes(TOKEN)));
    });
  });
});
