import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, beforeEach, describe, it, type TestContext} from 'node:test';

import {log as globalLog, type MessageObject} from '@appium/logger';

import {log} from '../../../lib/logger.js';
import {clear as clearLogSink} from '../../../lib/logsink.js';
import {finalizeSchema, getSchema, init, main, readConfigFile, validate} from '../../../lib/main.js';
import {resetSchema} from '../../../lib/schema/schema.js';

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

  describe('extension schemas', function () {
    beforeEach(resetSchema);
    after(resetSchema);

    async function homeWithDriver(option: string, driverName: string) {
      const appiumHome = await mkdtemp(path.join(cliHome, 'home-'));
      const dir = path.join(appiumHome, 'node_modules', 'example-driver');
      await mkdir(dir, {recursive: true});
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'example-driver',
          type: 'module',
          version: '1.0.0',
          peerDependencies: {appium: '*'},
          appium: {
            driverName,
            automationName: 'Example',
            platformNames: ['Android'],
            mainClass: 'ExampleDriver',
            schema: {type: 'object', properties: {[option]: {type: 'integer', default: 42}}},
          },
        }),
      );
      await writeFile(path.join(dir, 'index.js'), 'export class ExampleDriver {}');
      return appiumHome;
    }

    async function initWithDriver(option: string, driverName = 'example') {
      return await init({appiumHome: await homeWithDriver(option, driverName), throwInsteadOfExit: true});
    }

    it('preserves server defaults when a later init loads a different schema for the same driver', async function () {
      const first = await initWithDriver('alpha');
      const schemas = await finalizeSchema();
      const second = await initWithDriver('beta');

      assert.ok(second.driverConfig.isInstalled('example'));
      assert.deepStrictEqual(first.parsedArgs.driver?.example, {alpha: 42});
      assert.deepStrictEqual(second.parsedArgs.driver?.example, {beta: 42});
      assert.strictEqual(first.appiumDriver.getCliArgsForDriver('example'), undefined);
      assert.strictEqual(second.appiumDriver.getCliArgsForDriver('example'), undefined);

      const ref = 'driver-example.json';
      assert.strictEqual(await finalizeSchema(), schemas);
      assert.deepStrictEqual(Object.keys(getSchema(ref).properties), ['alpha']);
      assert.deepStrictEqual(validate({alpha: 1}, ref), []);
      assert.ok(validate({beta: 1}, ref).length);
    });

    it('loads different drivers without replacing the standalone schema', async function () {
      await initWithDriver('port', 'alpha');
      const schema = getSchema('driver-alpha.json');
      const second = await initWithDriver('port', 'beta');
      assert.deepStrictEqual(second.parsedArgs.driver, {beta: {port: 42}});
      assert.strictEqual(getSchema('driver-alpha.json'), schema);
    });

    async function startServer(t: TestContext, appiumHome: string) {
      const maxListeners = process.getMaxListeners();
      t.after(() => process.setMaxListeners(maxListeners));
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        const existing = new Set(process.listeners(signal));
        t.after(() => {
          for (const listener of process.listeners(signal)) {
            if (!existing.has(listener)) {
              process.off(signal, listener);
            }
          }
        });
      }
      const server = await main({
        appiumHome,
        address: '127.0.0.1',
        port: 0,
        throwInsteadOfExit: true,
      });
      t.after(async () => await server.close());
      return server;
    }

    it('keeps the standalone schema during driver import in a second startup', async function (t) {
      await initWithDriver('port', 'alpha');
      const home = await homeWithDriver('port', 'beta');
      const dir = path.join(home, 'node_modules', 'example-driver');
      const api = new URL('../../../lib/main.js', import.meta.url).href;
      await writeFile(path.join(dir, 'config.json'), JSON.stringify({server: {driver: {alpha: {port: 1}}}}));
      await writeFile(
        path.join(dir, 'index.js'),
        `import {writeFileSync} from 'node:fs';
         import {fileURLToPath} from 'node:url';
         import {finalizeSchema, getSchema, readConfigFile, validate} from ${JSON.stringify(api)};
         const ref = 'driver-alpha.json';
         const schema = getSchema(ref);
         const schemas = await finalizeSchema();
         const config = await readConfigFile(fileURLToPath(new URL('./config.json', import.meta.url)));
         const result = {sameSchema: schemas[ref] === schema, errors: validate({port: 1}, ref), configErrors: config.errors};
         writeFileSync(new URL('./lookup.json', import.meta.url), JSON.stringify(result));
         export class ExampleDriver {}`,
      );
      await startServer(t, home);
      assert.deepStrictEqual(JSON.parse(await readFile(path.join(dir, 'lookup.json'), 'utf8')), {
        sameSchema: true,
        errors: [],
        configErrors: [],
      });
    });

    it('keeps the standalone schema inside HTTP request callbacks after main returns', async function (t) {
      await initWithDriver('port', 'alpha');
      const ref = 'driver-alpha.json';
      const schema = getSchema(ref);
      const schemas = await finalizeSchema();
      const server = await startServer(t, await homeWithDriver('port', 'beta'));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      assert.strictEqual(getSchema(ref), schema);

      async function checkSchema() {
        assert.strictEqual(getSchema(ref), schema);
        assert.deepStrictEqual(validate({port: 1}, ref), []);
        assert.strictEqual(await finalizeSchema(), schemas);
      }
      const checked = new Promise<void>((resolve) => {
        server.once('request', () => resolve(checkSchema()));
      });
      const [response] = await Promise.all([
        fetch(`http://127.0.0.1:${address.port}/status`, {headers: {connection: 'close'}}),
        checked,
      ]);
      assert.strictEqual(response.status, 200);
      await response.text();
    });

    it('preserves a schema finalized before startup', async function () {
      const schemas = await finalizeSchema();
      const server = await initWithDriver('alpha');
      assert.deepStrictEqual(server.parsedArgs.driver?.example, {alpha: 42});
      assert.strictEqual(await finalizeSchema(), schemas);
    });

    it('retains the first finalized schema for diagnostics when config validation fails', async function () {
      const appiumHome = await homeWithDriver('port', 'alpha');
      const configFile = path.join(appiumHome, 'invalid.json');
      await writeFile(configFile, JSON.stringify({server: {port: 'invalid'}}));
      await assert.rejects(init({appiumHome, configFile, throwInsteadOfExit: true}), /Errors in config file/);
      const schema = getSchema('driver-alpha.json');
      assert.ok((await readConfigFile(configFile)).errors?.length);
      const next = await initWithDriver('port', 'beta');
      assert.deepStrictEqual(next.parsedArgs.driver, {beta: {port: 42}});
      assert.strictEqual(getSchema('driver-alpha.json'), schema);
    });

    it('keeps the standalone schema when initialization fails', async function () {
      await initWithDriver('alpha');
      const configFile = path.join(cliHome, 'invalid.json');
      await writeFile(configFile, JSON.stringify({server: {port: 'invalid'}}));
      await assert.rejects(init({appiumHome: cliHome, configFile, throwInsteadOfExit: true}), /Errors in config file/);
      assert.deepStrictEqual(Object.keys(getSchema('driver-example.json').properties), ['alpha']);
    });

    it('keeps plugin defaults and config overrides separate across concurrent servers', async function () {
      async function initWithPlugin(option: string, value: number) {
        const appiumHome = await homeWithDriver('port', 'example');
        const dir = path.join(appiumHome, 'node_modules', 'example-plugin');
        await mkdir(dir, {recursive: true});
        await writeFile(
          path.join(dir, 'package.json'),
          JSON.stringify({
            name: 'example-plugin',
            version: '1.0.0',
            peerDependencies: {appium: '*'},
            appium: {
              pluginName: 'example',
              mainClass: 'ExamplePlugin',
              schema: {
                type: 'object',
                properties: {
                  [option]: {type: 'integer', default: value},
                  limit: {type: 'integer', default: 1},
                },
              },
            },
          }),
        );
        const configFile = path.join(appiumHome, 'config.json');
        await writeFile(configFile, JSON.stringify({server: {plugin: {example: {limit: value + 1}}}}));
        return await init({appiumHome, configFile, throwInsteadOfExit: true});
      }

      const [first, second] = await Promise.all([initWithPlugin('alpha', 10), initWithPlugin('beta', 20)]);
      assert.ok(first.pluginConfig.isInstalled('example'));
      assert.ok(second.pluginConfig.isInstalled('example'));
      assert.deepStrictEqual(first.appiumDriver.getCliArgsForPlugin('example'), {alpha: 10, limit: 11});
      assert.deepStrictEqual(second.appiumDriver.getCliArgsForPlugin('example'), {beta: 20, limit: 21});
      assert.deepStrictEqual(first.parsedArgs.driver?.example, {port: 42});
      assert.deepStrictEqual(second.parsedArgs.driver?.example, {port: 42});
    });

    it('isolates schemas during overlapping initializations', async function () {
      const [first, second] = await Promise.all([initWithDriver('alpha'), initWithDriver('beta')]);
      assert.deepStrictEqual(first.parsedArgs.driver?.example, {alpha: 42});
      assert.deepStrictEqual(second.parsedArgs.driver?.example, {beta: 42});
    });
  });

  describe('server arguments', function () {
    it('should reject a shutdown timeout that does not fit into a timer', async function () {
      await assert.rejects(
        init({appiumHome: cliHome, shutdownTimeout: 2147483648, throwInsteadOfExit: true}),
        /shutdownTimeout must be <= 2147483647/,
      );
    });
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
