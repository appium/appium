import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it, type TestContext} from 'node:test';

import {log as globalLog, type MessageObject} from '@appium/logger';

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

  describe('config file', function () {
    it('should name the config file if a section in it has no data', async function () {
      const configFile = path.join(cliHome, 'no-data.yaml');
      await writeFile(configFile, 'server:\n  # port: 31337\n');
      await assert.rejects(init({appiumHome: cliHome, showConfig: true, configFile}), (err: Error) => {
        assert.ok(err.message.startsWith(`Errors in config file ${configFile}:`));
        return true;
      });
    });
  });

  describe('coercion warnings from the command line', function () {
    function assertWarningWasRedacted(warnings: string[]): void {
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].includes('***'));
      assert.ok(!warnings[0].includes(TOKEN));
    }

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
      assertWarningWasRedacted(warnings);
    });

    it('should redact a coerced port in the show-config warning', async function (t) {
      const warnings = await initFromArgv(t, ['--show-config', '--port', TOKEN, '--log-filters', filtersPath]);
      assertWarningWasRedacted(warnings);
    });

    it('should keep an existing log filter after show-config masks the warning with another rule', async function (t) {
      const kept = 'kept-secret';
      await log.unwrap().loadSecureValuesPreprocessingRules([{text: kept, replacer: '***'}]);
      const warnings = await initFromArgv(t, ['--show-config', '--port', TOKEN, '--log-filters', filtersPath]);
      assertWarningWasRedacted(warnings);
      const seen: string[] = [];
      const onWarn = ({message}: MessageObject) => seen.push(message);
      globalLog.on('log.warn', onWarn);
      try {
        log.warn(`token ${kept} and ${TOKEN}`);
      } finally {
        globalLog.off('log.warn', onWarn);
      }
      assert.deepStrictEqual(seen, [`token *** and ${TOKEN}`]);
    });

    it('should redact a coerced port in the show-debug-info warning', {timeout: 20000}, async function (t) {
      const warnings = await initFromArgv(t, ['--show-debug-info', '--port', TOKEN, '--log-filters', filtersPath]);
      assertWarningWasRedacted(warnings);
    });

    it('should show config when a coerced port meets an invalid log filter', async function (t) {
      const warnings = await initFromArgv(t, ['--show-config', '--port', '4723abc', '--log-filters', badFiltersPath]);
      assert.deepStrictEqual(warnings, [
        'The log filtering rules could not be loaded',
        'The value of --port was coerced',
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
        'The value of --port was coerced',
      ]);
      assert.ok(!messages.some((message) => message.includes(TOKEN)));
    });
  });
});
