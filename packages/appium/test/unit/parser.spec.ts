import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, it, beforeEach, before, after} from 'node:test';

import fakeDriverSchema from '@appium/fake-driver/build/lib/fake-driver-schema.js';

import {normalizeConfig, readConfigFile} from '../../lib/bootstrap/config-file.js';
import {ArgParser, getParser} from '../../lib/cli/parser.js';
import {DRIVER_TYPE, PLUGIN_TYPE, SETUP_SUBCOMMAND} from '../../lib/constants.js';
import {INSTALL_TYPES} from '../../lib/extension/manifest/index.js';
import {log} from '../../lib/logger.js';
import {stripColorCodes} from '../../lib/logsink.js';
import * as schema from '../../lib/schema/schema.js';
import type {DeferredLogMessage} from '../../lib/utils/deferred-log.js';
import {resolveFixture} from '../helpers.js';

function numberWarning(value: string, flag: string): DeferredLogMessage {
  const fallback = `The value of ${flag} was coerced`;
  return {text: `The value '${value}' of ${flag} was coerced`, fallback};
}

// these paths should not make assumptions about the current working directory
const ALLOW_FIXTURE = resolveFixture('allow-feat.txt');
const DENY_FIXTURE = resolveFixture('deny-feat.txt');
const CAPS_FIXTURE = resolveFixture('caps.json');
const LOG_FILTERS_FIXTURE = resolveFixture('log-filters.json');

describe('parser', function () {
  let p: ArgParser;

  describe('Main Parser', function () {
    beforeEach(async function () {
      p = await getParser(true);
    });

    it('should accept only server and driver subcommands', function () {
      p.parseArgs([]);
      p.parseArgs(['server']);
      p.parseArgs([DRIVER_TYPE, 'list']);
      assert.throws(() => p.parseArgs(['foo']));
      assert.throws(() => p.parseArgs(['foo --bar']));
    });
  });

  describe('Server Parser', function () {
    describe('Appium arguments', function () {
      beforeEach(async function () {
        p = await getParser(true);
      });

      it('should return an arg parser', function () {
        assert.ok(p.parseArgs);
        assert.ok(Object.hasOwn(p.parseArgs([]), 'port'));
      });
      it('should default to the server subcommand', function () {
        assert.strictEqual(p.parseArgs([]).subcommand, 'server');
        assert.deepStrictEqual(p.parseArgs([]), p.parseArgs(['server']));
      });
      it('should keep the raw server flags array', function () {
        assert.ok(p.rawArgs);
      });
      it('should have help for every arg', function () {
        for (const arg of p.rawArgs) {
          assert.ok(Object.hasOwn(arg[1], 'help'));
        }
      });

      describe('invalid arguments', function () {
        /** Schema validation errors are colorized when stdout is a TTY; strip that before matching. */
        function throwsUncolored(fn: () => unknown, regex: RegExp) {
          assert.throws(() => {
            try {
              fn();
            } catch (e) {
              throw new Error(stripColorCodes((e as Error).message), {cause: e});
            }
          }, regex);
        }

        it('should throw an error with unknown argument', function () {
          assert.throws(() => {
            p.parseArgs(['--apple']);
          }, /unrecognized arguments: --apple/i);
        });

        // FIXME: this test will not work until we restore the formatting restriction to the address validation
        // see #18716
        it.skip('should throw an error for an invalid value ("hostname")', function () {
          throwsUncolored(() => p.parseArgs(['--address', '-42']), /must match format "hostname"/i);
        });

        it('should throw an error for an invalid value ("uri")', function () {
          throwsUncolored(() => p.parseArgs(['--webhook', 'blub']), /must match format "uri"/i);
        });

        it('should throw an error for an invalid value (using "enum")', function () {
          throwsUncolored(() => p.parseArgs(['--log-level', '-42']), /must be equal to one of the allowed values/i);
        });

        it('should throw an error for a shutdown timeout that does not fit into a timer', function () {
          throwsUncolored(() => p.parseArgs(['--shutdown-timeout', '2147483648']), /must be <= 2147483647/);
        });

        it('should throw an error for incorrectly formatted arg (matching "dest")', function () {
          assert.throws(() => {
            p.parseArgs(['--loglevel', '-42']);
          }, /unrecognized arguments: --loglevel/i);
        });
      });

      it('should parse app URL rules correctly from a string', function () {
        const appUrlRules = {allow: ['*.example.com', '10.0.0.0/8'], httpsOnly: true, maxRedirects: 0};
        const args = p.parseArgs(['--app-url-rules', JSON.stringify(appUrlRules)]);
        assert.deepStrictEqual(args.appUrlRules, appUrlRules);
      });

      it('should throw an error with invalid arg to app URL rules', function () {
        const throwsUncolored = (args: string[], regex: RegExp) =>
          assert.throws(() => {
            try {
              p.parseArgs(['--app-url-rules', ...args]);
            } catch (e) {
              throw new Error(stripColorCodes((e as Error).message), {cause: e});
            }
          }, regex);
        throwsUncolored(['42'], /'42' must be a plain object/);
        throwsUncolored(['[]'], /'\[\]' must be a plain object/);
        throwsUncolored(['does/not/exist.json'], /invalid.+value: 'does\/not\/exist\.json'/);
        throwsUncolored(['{"unknownRule": true}'], /unknownRule is not expected to be here/);
        throwsUncolored(['{"httpsOnly": "yes"}'], /type must be boolean/);
        throwsUncolored(['{"maxRedirects": -1}'], /minimum must be >= 0/);
        throwsUncolored(['{"allow": "example.com"}'], /type must be array/);
      });

      it('should parse default capabilities correctly from a string', function () {
        const defaultCapabilities = {a: 'b'};
        const args = p.parseArgs(['--default-capabilities', JSON.stringify(defaultCapabilities)]);
        assert.deepStrictEqual(args.defaultCapabilities, defaultCapabilities);
      });

      it('should parse default capabilities which are longer than the max filename length', function () {
        // a value this long fails stat() with ENAMETOOLONG instead of ENOENT on posix systems
        const defaultCapabilities = {'appium:app': 'a'.repeat(300)};
        const args = p.parseArgs(['--default-capabilities', JSON.stringify(defaultCapabilities)]);
        assert.deepStrictEqual(args.defaultCapabilities, defaultCapabilities);
      });

      it('should parse default capabilities correctly from a file', function () {
        const defaultCapabilities = {a: 'b'};
        const args = p.parseArgs(['--default-capabilities', CAPS_FIXTURE]);
        assert.deepStrictEqual(args.defaultCapabilities, defaultCapabilities);
      });

      it('should throw an error with invalid arg to default capabilities', function () {
        assert.throws(() => p.parseArgs(['-dc', '42']));
        assert.throws(() => p.parseArgs(['-dc', 'false']));
        assert.throws(() => p.parseArgs(['-dc', 'null']));
        assert.throws(() => p.parseArgs(['-dc', 'does/not/exist.json']));
      });

      it('should parse --allow-insecure correctly', function () {
        assert.strictEqual((p.parseArgs([]) as {allowInsecure?: unknown}).allowInsecure, undefined);
        assert.deepStrictEqual(p.parseArgs(['--allow-insecure', '']).allowInsecure, []);
        assert.deepStrictEqual(p.parseArgs(['--allow-insecure', '*:foo']).allowInsecure, ['*:foo']);
        assert.deepStrictEqual(p.parseArgs(['--allow-insecure', '*:foo,*:bar']).allowInsecure, ['*:foo', '*:bar']);
        assert.deepStrictEqual(p.parseArgs(['--allow-insecure', '*:foo ,*:bar']).allowInsecure, ['*:foo', '*:bar']);
      });

      it('should parse --address correctly', function () {
        assert.strictEqual(p.parseArgs(['--address', 'localhost']).address, 'localhost');
        assert.strictEqual(p.parseArgs(['--address', 'appium.net']).address, 'appium.net');
        assert.strictEqual(p.parseArgs(['--address', '127.0.0.1']).address, '127.0.0.1');
        assert.strictEqual(p.parseArgs(['--address', '10.0.0.1']).address, '10.0.0.1');
        assert.strictEqual(p.parseArgs(['--address', '::']).address, '::');
        assert.strictEqual(p.parseArgs(['--address', '::1']).address, '::1');
        assert.strictEqual(
          p.parseArgs(['--address', '2a02:8888:9a80:158:2418:a474:43c6:1b78']).address,
          '2a02:8888:9a80:158:2418:a474:43c6:1b78',
        );
      });

      it('should parse --deny-insecure correctly', function () {
        assert.strictEqual((p.parseArgs([]) as {denyInsecure?: unknown}).denyInsecure, undefined);
        assert.deepStrictEqual(p.parseArgs(['--deny-insecure', '']).denyInsecure, []);
        assert.deepStrictEqual(p.parseArgs(['--deny-insecure', '*:foo']).denyInsecure, ['*:foo']);
        assert.deepStrictEqual(p.parseArgs(['--deny-insecure', '*:foo,*:bar']).denyInsecure, ['*:foo', '*:bar']);
        assert.deepStrictEqual(p.parseArgs(['--deny-insecure', '*:foo ,*:bar']).denyInsecure, ['*:foo', '*:bar']);
      });

      it('should parse --allow-insecure & --deny-insecure from files', function () {
        const parsed = p.parseArgs(['--allow-insecure', ALLOW_FIXTURE, '--deny-insecure', DENY_FIXTURE]);
        assert.deepStrictEqual(parsed.allowInsecure, ['*:feature1', '*:feature2', '*:feature3']);
        assert.deepStrictEqual(parsed.denyInsecure, ['*:nofeature1', '*:nofeature2', '*:nofeature3']);
      });

      it('should treat --allow-insecure as a feature name even if a directory with that name exists', function () {
        const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'appium-allow-insecure-'));
        mkdirSync(path.join(tmpDir, 'adb_shell'));
        const prevCwd = process.cwd();
        try {
          process.chdir(tmpDir);
          assert.deepStrictEqual(p.parseArgs(['--allow-insecure', 'adb_shell']).allowInsecure, ['adb_shell']);
        } finally {
          process.chdir(prevCwd);
          rmSync(tmpDir, {recursive: true, force: true});
        }
      });

      it('should allow a string for --use-drivers', function () {
        assert.deepStrictEqual(p.parseArgs(['--use-drivers', 'fake']).useDrivers, ['fake']);
      });

      it('should allow multiple --use-drivers', function () {
        assert.deepStrictEqual(p.parseArgs(['--use-drivers', 'fake,phony']).useDrivers, ['fake', 'phony']);
      });

      it('should respect --relaxed-security', function () {
        assert.strictEqual(p.parseArgs(['--relaxed-security']).relaxedSecurityEnabled, true);
      });

      it('should recognize --log-level', function () {
        assert.strictEqual(p.parseArgs(['--log-level', 'debug']).loglevel, 'debug');
      });

      it('should normalize hyphenated server args to dest form (normalizeServerArgs)', function () {
        const obj = {'log-level': 'error', port: 4723};
        ArgParser.normalizeServerArgs(obj);
        assert.strictEqual((obj as any).loglevel, 'error');
        assert.ok(!Object.hasOwn(obj, 'log-level'));
        assert.strictEqual((obj as any).port, 4723);
      });

      it('should parse a file for --log-filters', function () {
        assert.ok(Object.hasOwn(p.parseArgs(['--log-filters', LOG_FILTERS_FIXTURE]), 'logFilters'));
      });

      it('should return a warning when an integer server argument is coerced', function (t) {
        const warn = t.mock.method(log, 'warn');
        const {args, warnings} = p.parseArgsWithWarnings(['--port', '4723abc']);
        assert.strictEqual(args.port, 4723);
        assert.deepStrictEqual(warnings, [numberWarning('4723abc', '--port')]);
        assert.strictEqual(warn.mock.callCount(), 0);
      });

      it('should return a warning for every coerced server argument', function () {
        const {warnings} = p.parseArgsWithWarnings(['--port', '4723abc', '--keep-alive-timeout', '9abc']);
        assert.deepStrictEqual(warnings, [
          numberWarning('4723abc', '--port'),
          numberWarning('9abc', '--keep-alive-timeout'),
        ]);
      });

      it('should keep coercion warnings with the parse that found them', function () {
        const first = p.parseArgsWithWarnings(['--port', '4723abc']);
        const second = p.parseArgsWithWarnings(['--port', '4723']);
        assert.deepStrictEqual(first.warnings, [numberWarning('4723abc', '--port')]);
        assert.deepStrictEqual(second.warnings, []);
      });

      it('should not carry warnings from a failed parse into the next one', function () {
        assert.throws(() => p.parseArgsWithWarnings(['--port', '4723abc', '--address', '-42']));
        assert.deepStrictEqual(p.parseArgsWithWarnings(['--port', '4723']).warnings, []);
      });

      it('should not queue a coercion after the parse has finished', function () {
        const first = p.parseArgsWithWarnings(['--port', '4723']);
        const coerce = [...p.rawArgs.values()].find((opts) => opts.dest === 'port')?.type;
        if (typeof coerce !== 'function') {
          throw new TypeError('port type should be a function');
        }
        assert.strictEqual((coerce as (value: string) => unknown)('4723abc'), 4723);
        assert.deepStrictEqual(first.warnings, []);
      });

      it('should not log when parseArgs coerces a value', function (t) {
        const warn = t.mock.method(log, 'warn');
        assert.strictEqual(p.parseArgs(['--port', '4723abc']).port, 4723);
        assert.strictEqual(warn.mock.callCount(), 0);
      });
    });

    describe('extension arguments', function () {
      beforeEach(async function () {
        schema.resetSchema();
        await schema.registerSchema(DRIVER_TYPE, 'fake', fakeDriverSchema);
        await schema.finalizeSchema();
        p = await getParser(true);
      });

      it('should parse driver args correctly from a string', async function () {
        // this test reads the actual schema provided by the fake driver.
        // the config file corresponds to that schema.
        // the command-line flags are derived also from the schema.
        // the result should be that the parsed args should match the config file.
        const {config} = await readConfigFile(resolveFixture('config', 'appium-config-driver-fake.json'));
        const fakeDriverArgs = {
          fake: {sillyWebServerPort: 1234, sillyWebServerHost: 'hey'},
        };
        const args = p.parseArgs([
          '--driver-fake-silly-web-server-port',
          String(fakeDriverArgs.fake.sillyWebServerPort),
          '--driver-fake-silly-web-server-host',
          fakeDriverArgs.fake.sillyWebServerHost,
        ]);

        assert.deepStrictEqual(args.driver.fake, (config as any)?.driver?.fake);
      });

      it('should name driver args from a config file the same way as from the CLI', function () {
        const config = normalizeConfig({
          server: {driver: {fake: {'silly-web-server-port': 1234, sillyWebServerHost: 'hey'}}},
        } as Parameters<typeof normalizeConfig>[0]);
        const args = p.parseArgs([
          '--driver-fake-silly-web-server-port',
          '1234',
          '--driver-fake-silly-web-server-host',
          'hey',
        ]);

        assert.deepStrictEqual((config as any).server.driver.fake, args.driver.fake);
      });

      it('should not yet apply defaults', function () {
        const args = p.parseArgs([]);
        assert.ok(!Object.hasOwn(args, DRIVER_TYPE));
      });

      it('should nicely handle extensions w/ dashes in them', async function () {
        schema.resetSchema();
        await schema.registerSchema(PLUGIN_TYPE, 'crypto-fiend', {
          type: 'object',
          properties: {elite: {type: 'boolean'}},
        });
        await schema.finalizeSchema();
        p = await getParser(true);
        const args = p.parseArgs(['--plugin-crypto-fiend-elite']);

        assert.strictEqual((args as any).plugin['crypto-fiend'].elite, true);
      });

      describe('when user supplies invalid args', function () {
        it('should error out', function () {
          assert.throws(() => p.parseArgs(['--driver-fake-silly-web-server-port', 'foo']), /must be integer/i);
        });
      });

      it('should not support --driver-args', function () {
        assert.throws(() => p.parseArgs(['--driver-args', '/some/file.json']), /unrecognized arguments/i);
      });

      it('should not support --plugin-args', function () {
        assert.throws(() => p.parseArgs(['--plugin-args', '/some/file.json']), /unrecognized arguments/i);
      });
    });
  });

  describe('Driver Parser', function () {
    let p: ArgParser;
    beforeEach(async function () {
      p = await getParser(true);
    });
    it('should not allow random sub-subcommands', function () {
      assert.throws(() => p.parseArgs([DRIVER_TYPE, 'foo']));
    });
    describe('list', function () {
      it('should allow an empty argument list', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'list']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'list');
        assert.strictEqual(args.showInstalled, false);
        assert.strictEqual(args.showUpdates, false);
        assert.strictEqual(args.json, false);
      });
      it('should allow json format', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'list', '--json']);
        assert.strictEqual(args.json, true);
      });
      it('should allow --installed', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'list', '--installed']);
        assert.strictEqual(args.showInstalled, true);
      });
      it('should allow --updates', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'list', '--updates']);
        assert.strictEqual(args.showUpdates, true);
      });
      it('should allow "ls" as an alias for "list"', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'ls']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'list');
        assert.strictEqual(args.showInstalled, false);
        assert.strictEqual(args.showUpdates, false);
        assert.strictEqual(args.json, false);
      });
    });
    describe('install', function () {
      it('should not allow an empty argument list', function () {
        assert.throws(() => p.parseArgs([DRIVER_TYPE, 'install']));
      });
      it('should take a driver name to install', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'install', 'foobar']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'install');
        assert.strictEqual(args.driver, 'foobar');
        assert.ok(!args.installType);
        assert.strictEqual(args.json, false);
      });
      it('should allow json format', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'install', 'foobar', '--json']);
        assert.strictEqual(args.json, true);
      });
      it('should allow --source', function () {
        for (const source of INSTALL_TYPES) {
          const args = p.parseArgs([DRIVER_TYPE, 'install', 'foobar', '--source', source]);
          assert.strictEqual(args.installType, source);
        }
      });
      it('should not allow unknown --source', function () {
        assert.throws(() => p.parseArgs([DRIVER_TYPE, 'install', 'fobar', '--source', 'blah']));
      });
    });
    describe('uninstall', function () {
      it('should not allow an empty argument list', function () {
        assert.throws(() => p.parseArgs([DRIVER_TYPE, 'uninstall']));
      });
      it('should take a driver name to uninstall', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'uninstall', 'foobar']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'uninstall');
        assert.strictEqual(args.driver, 'foobar');
        assert.strictEqual(args.json, false);
      });
      it('should allow json format', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'uninstall', 'foobar', '--json']);
        assert.strictEqual(args.json, true);
      });
    });
    describe('update', function () {
      it('should not allow an empty argument list', function () {
        assert.throws(() => p.parseArgs([DRIVER_TYPE, 'update']));
      });
      it('should take a driver name to update', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'update', 'foobar']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'update');
        assert.strictEqual(args.driver, 'foobar');
        assert.strictEqual(args.json, false);
      });
      it('should allow json format', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'update', 'foobar', '--json']);
        assert.strictEqual(args.json, true);
      });
    });
    describe('run', function () {
      it('should not allow an empty driver argument list', function () {
        assert.throws(() => p.parseArgs([DRIVER_TYPE, 'run']));
      });
      it('should allow no driver scriptName', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'run', 'foo']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'run');
        assert.strictEqual(args.driver, 'foo');
        assert.strictEqual(args.scriptName, null);
        assert.strictEqual(args.json, false);
      });
      it('should take a driverName and scriptName to run', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'run', 'foo', 'bar']);
        assert.strictEqual(args.subcommand, DRIVER_TYPE);
        assert.strictEqual(args.driverCommand, 'run');
        assert.strictEqual(args.driver, 'foo');
        assert.strictEqual(args.scriptName, 'bar');
        assert.strictEqual(args.json, false);
      });
      it('should allow json format for driver', function () {
        const args = p.parseArgs([DRIVER_TYPE, 'run', 'foo', 'bar', '--json']);
        assert.strictEqual(args.json, true);
      });
      it('should not allow an empty plugin argument list', function () {
        assert.throws(() => p.parseArgs([PLUGIN_TYPE, 'run']));
      });
      it('should allow no plugin scriptName', function () {
        const args = p.parseArgs([PLUGIN_TYPE, 'run', 'foo']);
        assert.strictEqual(args.subcommand, PLUGIN_TYPE);
        assert.strictEqual(args.pluginCommand, 'run');
        assert.strictEqual(args.plugin, 'foo');
        assert.strictEqual(args.scriptName, null);
        assert.strictEqual(args.json, false);
      });
      it('should take a pluginName and scriptName to run', function () {
        const args = p.parseArgs([PLUGIN_TYPE, 'run', 'foo', 'bar']);
        assert.strictEqual(args.subcommand, PLUGIN_TYPE);
        assert.strictEqual(args.pluginCommand, 'run');
        assert.strictEqual(args.plugin, 'foo');
        assert.strictEqual(args.scriptName, 'bar');
        assert.strictEqual(args.json, false);
      });
      it('should allow json format for plugin', function () {
        const args = p.parseArgs([PLUGIN_TYPE, 'run', 'foo', 'bar', '--json']);
        assert.strictEqual(args.json, true);
      });
    });
  });

  describe('Setup Parser', function () {
    let p: ArgParser;
    beforeEach(async function () {
      p = await getParser(true);
    });
    it('should not allow random sub-subcommands', function () {
      assert.throws(() => p.parseArgs([SETUP_SUBCOMMAND, 'foo']));
    });

    describe('all', function () {
      it('should allow an empty argument mobile', function () {
        const args = p.parseArgs([SETUP_SUBCOMMAND, 'mobile']);
        assert.strictEqual(args.subcommand, SETUP_SUBCOMMAND);
        assert.strictEqual(args.setupCommand, 'mobile');
      });
    });
  });

  describe('getParser() and process.argv[1]', function () {
    let argv1: string | undefined;

    before(function () {
      argv1 = process.argv[1];
    });

    beforeEach(function () {
      schema.resetSchema();
    });

    after(function () {
      (process.argv as (string | undefined)[])[1] = argv1;
    });

    it('should not fail if process.argv[1] is undefined', async function () {
      (process.argv as (string | undefined)[])[1] = undefined;
      const args = await getParser();
      assert.strictEqual(args.prog, 'appium');
    });

    it('should set "prog" to process.argv[1]', async function () {
      process.argv[1] = 'Hello World';
      const args = await getParser();
      assert.strictEqual(args.prog, 'Hello World');
    });
  });
});
