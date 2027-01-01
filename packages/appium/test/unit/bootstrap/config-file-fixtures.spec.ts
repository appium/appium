import assert from 'node:assert/strict';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, afterEach, beforeEach, mock} from 'node:test';

import {util} from '@appium/support';

import {readConfigFile} from '../../../lib/bootstrap/config-file.js';
import {DRIVER_TYPE} from '../../../lib/constants.js';
import {finalizeSchema, registerSchema, resetSchema} from '../../../lib/schema/schema.js';
import extSchema from '../../fixtures/driver-schema.js';
import {resolveFixture} from '../../helpers.js';

const resolveConfigFixture = (name: string) => resolveFixture('config', name);

describe('config file behavior', function () {
  const GOOD_FILEPATH = resolveConfigFixture('appium-config-good.json');
  const BAD_FILEPATH = resolveConfigFixture('appium-config-bad.json');
  const SECURITY_ARRAY_FILEPATH = resolveConfigFixture('appium-config-security-array.json');
  const SECURITY_DELIMITED_FILEPATH = resolveConfigFixture('appium-config-security-delimited.json');
  const SECURITY_PATH_FILEPATH = resolveConfigFixture('appium-config-security-path.json');
  const UNKNOWN_PROPS_FILEPATH = resolveConfigFixture('appium-config-ext-unknown-props.json');
  const EXT_PROPS_FILEPATH = resolveConfigFixture('appium-config-ext-good.json');
  const LOG_FILTERS_FILEPATH = resolveConfigFixture('appium-config-log-filters.json');

  beforeEach(async function () {
    await finalizeSchema();
  });

  afterEach(function () {
    resetSchema();
  });

  describe('when provided a path to a config file', function () {
    describe('when the config file is valid per the schema', function () {
      it('should return a valid config object', async function () {
        const result = await readConfigFile(GOOD_FILEPATH);
        assert.deepStrictEqual(result, {
          config: {
            server: {
              address: '0.0.0.0',
              allowInsecure: [],
              basePath: '/',
              defaultCapabilities: {},
              denyInsecure: [],
              keepAliveTimeout: 600,
              localTimezone: false,
              logFile: '/tmp/appium.log',
              loglevel: 'info',
              logNoColors: false,
              logTimestamp: false,
              longStacktrace: false,
              noPermsCheck: false,
              port: 31337,
              relaxedSecurityEnabled: true,
              sessionOverride: false,
              tmpDir: '/tmp',
              useDrivers: [],
              usePlugins: ['all'],
              webhook: 'http://0.0.0.0/hook',
            },
          },
          filepath: GOOD_FILEPATH,
          errors: [],
        });
      });

      describe('`server.allow-insecure` behavior', function () {
        describe('when a string path', function () {
          it('should return errors', async function () {
            const result = await readConfigFile(SECURITY_PATH_FILEPATH);
            assert.strictEqual(result.errors?.[0]?.instancePath, '/server/allow-insecure');
          });
        });

        describe('when a comma-delimited string', function () {
          it('should return errors', async function () {
            const result = await readConfigFile(SECURITY_DELIMITED_FILEPATH);
            assert.strictEqual(result.errors?.[0]?.instancePath, '/server/allow-insecure');
          });
        });

        describe('when an array', function () {
          it('should return a valid config object', async function () {
            const result = await readConfigFile(SECURITY_ARRAY_FILEPATH);
            assert.deepStrictEqual(result, {
              config: {
                server: {
                  allowInsecure: ['*:foo', '*:bar', '*:baz'],
                },
              },
              filepath: SECURITY_ARRAY_FILEPATH,
              errors: [],
            });
          });
        });
      });

      describe('`server.log-filters` behavior', function () {
        describe('when the log filters are valid', function () {
          it('should return a valid config object', async function () {
            const result = await readConfigFile(LOG_FILTERS_FILEPATH);
            assert.deepStrictEqual(result, {
              config: {
                server: {
                  logFilters: [
                    {text: 'foo', replacer: 'bar'},
                    {pattern: '/foo/', flags: 'i'},
                  ],
                },
              },
              filepath: LOG_FILTERS_FILEPATH,
              errors: [],
            });
          });
        });
      });
    });

    describe('when the config file is invalid per the schema', function () {
      describe('without extensions', function () {
        it('should return an object containing errors', async function () {
          const result = await readConfigFile(BAD_FILEPATH);
          assert.deepStrictEqual(result.config, {
            appiumHome: 'foo',
            server: {
              address: '0.0.0.0',
              allowInsecure: {},
              basePath: '/',
              defaultCapabilities: {},
              denyInsecure: [],
              keepAliveTimeout: 0,
              localTimezone: false,
              logFile: '/tmp/appium.log',
              loglevel: 'smoosh',
              logNoColors: 1,
              logTimestamp: false,
              longStacktrace: false,
              noPermsCheck: false,
              port: '31337',
              relaxedSecurityEnabled: false,
              sessionOverride: false,
              tmpDir: '/tmp',
              useDrivers: [],
              usePlugins: ['all'],
              webhook: 'http://0.0.0.0/hook',
            },
          });
          assert.strictEqual(result.filepath, BAD_FILEPATH);
          assert.strictEqual(result.errors?.length, 5);
          assert.ok(
            result.errors?.some((error) =>
              util.isEqual(error, {
                instancePath: '',
                schemaPath: '#/additionalProperties',
                keyword: 'additionalProperties',
                params: {
                  additionalProperty: 'appium-home',
                },
                message: 'must NOT have additional properties',
                isIdentifierLocation: true,
              }),
            ),
          );
          assert.strictEqual(typeof result.reason, 'string');
        });
      });

      describe('with extensions', function () {
        let result: Awaited<ReturnType<typeof readConfigFile>>;

        beforeEach(async function () {
          resetSchema();
          await registerSchema(DRIVER_TYPE, 'fake', extSchema as Parameters<typeof registerSchema>[2]);
          await finalizeSchema();
        });

        describe('when provided a config file with unknown properties', function () {
          beforeEach(async function () {
            result = await readConfigFile(UNKNOWN_PROPS_FILEPATH);
          });
          it('should return an object containing errors', function () {
            assert.deepStrictEqual(result.errors, [
              {
                instancePath: '/server/driver/fake',
                schemaPath: 'driver-fake.json/additionalProperties',
                keyword: 'additionalProperties',
                params: {additionalProperty: 'bubb'},
                message: 'must NOT have additional properties',
                isIdentifierLocation: true,
              },
            ]);
          });
        });

        describe('when provided a config file with valid properties', function () {
          beforeEach(async function () {
            result = await readConfigFile(EXT_PROPS_FILEPATH);
          });
          it('should return an object containing no errors', function () {
            assert.deepStrictEqual(result.errors, []);
          });
        });
      });
    });
  });

  describe('when the config file is in a temporary directory', function () {
    const CONFIG = {server: {port: 31337}};
    const JSON_CONTENT = JSON.stringify(CONFIG);
    const YAML_CONTENT = 'server:\n  port: 31337\n';
    const CJS_CONTENT = `module.exports = ${JSON_CONTENT};\n`;
    const ESM_CONTENT = `export default ${JSON_CONTENT};\n`;
    // the files listed in the config guide as automatically discovered, in the order of precedence
    const DISCOVERED_FILES: [filename: string, content: string][] = [
      ['package.json', JSON.stringify({appiumConfig: CONFIG})],
      ['.appiumrc.json', JSON_CONTENT],
      ['.appiumrc.js', CJS_CONTENT],
      ['.appiumrc.cjs', CJS_CONTENT],
      ['.appiumrc.mjs', ESM_CONTENT],
      ['.config/appiumrc', JSON_CONTENT],
      ['.config/appiumrc.json', JSON_CONTENT],
      ['.config/appiumrc.js', CJS_CONTENT],
      ['.config/appiumrc.cjs', CJS_CONTENT],
      ['.config/appiumrc.mjs', ESM_CONTENT],
      ['appium.config.js', CJS_CONTENT],
      ['appium.config.cjs', CJS_CONTENT],
      ['appium.config.mjs', ESM_CONTENT],
      ['.appiumrc.yaml', YAML_CONTENT],
      ['.appiumrc.yml', YAML_CONTENT],
      ['.appiumrc', JSON_CONTENT],
    ];
    // files which have some content, but no config in it
    const NO_CONFIG_FILES: [filename: string, content: string][] = [
      ['.appiumrc.yaml', '# server:\n#   port: 31337\n'],
      ['.appiumrc.yml', '# server:\n#   port: 31337\n'],
      ['.appiumrc', 'null\n'],
      ['.appiumrc.mjs', `export const config = ${JSON_CONTENT};\n`],
      ['package.json', JSON.stringify({name: 'foo'})],
    ];

    let prevCwd: string;
    let homeDir: string;
    let projectDir: string;

    async function writeConfig(dir: string, filename: string, content: string): Promise<string> {
      const filepath = path.join(dir, filename);
      await mkdir(path.dirname(filepath), {recursive: true});
      await writeFile(filepath, content, 'utf8');
      return filepath;
    }

    beforeEach(async function () {
      prevCwd = process.cwd();
      homeDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'appium-config-search-')));
      projectDir = path.join(homeDir, 'project');
      await mkdir(projectDir);
      // the search stops there, so files outside of the temporary directory do not matter
      mock.method(os, 'homedir', () => homeDir);
      process.chdir(projectDir);
    });

    afterEach(async function () {
      process.chdir(prevCwd);
      mock.restoreAll();
      await rm(homeDir, {recursive: true, force: true});
    });

    describe('when not provided a path to a config file', function () {
      for (const [filename, content] of DISCOVERED_FILES) {
        it(`should discover ${filename} in the current working directory`, async function () {
          const filepath = await writeConfig(projectDir, filename, content);
          assert.deepStrictEqual(await readConfigFile(), {config: CONFIG, filepath, errors: []});
        });
      }

      it('should prefer the discovered files in the documented order', async function () {
        for (const [filename, content] of DISCOVERED_FILES) {
          await writeConfig(projectDir, filename, content);
        }
        const found: string[] = [];
        for (let i = 0; i < DISCOVERED_FILES.length; i++) {
          const {filepath} = await readConfigFile();
          assert.ok(filepath);
          found.push(path.relative(projectDir, filepath).replaceAll(path.sep, '/'));
          await rm(filepath);
        }
        assert.deepStrictEqual(
          found,
          DISCOVERED_FILES.map(([filename]) => filename),
        );
      });

      it('should prefer a file in a nearer directory', async function () {
        await writeConfig(homeDir, '.appiumrc.json', JSON_CONTENT);
        const filepath = await writeConfig(projectDir, '.appiumrc', JSON_CONTENT);
        assert.strictEqual((await readConfigFile()).filepath, filepath);
      });

      it('should not search above the home directory', async function () {
        await writeConfig(homeDir, '.appiumrc.json', JSON_CONTENT);
        mock.method(os, 'homedir', () => projectDir);
        assert.deepStrictEqual(await readConfigFile(), {});
      });

      for (const [filename, content] of [...NO_CONFIG_FILES, ['.appiumrc.json', ' \n']]) {
        describe(`when ${filename} has ${content.trim() ? 'no config in it' : 'no content'}`, function () {
          beforeEach(async function () {
            await writeConfig(projectDir, filename, content);
          });

          it('should not load anything if there are no other files', async function () {
            assert.deepStrictEqual(await readConfigFile(), {});
          });

          it('should go on to the parent directory', async function () {
            const filepath = await writeConfig(homeDir, '.appiumrc.json', JSON_CONTENT);
            assert.deepStrictEqual(await readConfigFile(), {config: CONFIG, filepath, errors: []});
          });
        });
      }

      it('should go on to the next file in the same directory if a file has no config in it', async function () {
        await writeConfig(projectDir, '.appiumrc.yaml', '# server:\n#   port: 31337\n');
        const filepath = await writeConfig(projectDir, '.appiumrc.yml', YAML_CONTENT);
        assert.deepStrictEqual(await readConfigFile(), {config: CONFIG, filepath, errors: []});
      });

      it('should return errors if a section has no data', async function () {
        const filepath = await writeConfig(projectDir, '.appiumrc.yaml', 'server:\n  # port: 31337\n');
        const result = await readConfigFile();
        assert.strictEqual(result.filepath, filepath);
        assert.deepStrictEqual(result.config, {server: null});
        assert.strictEqual(result.errors?.[0]?.instancePath, '/server');
      });
    });

    describe('when provided a path to a config file', function () {
      for (const [filename, content] of NO_CONFIG_FILES) {
        it(`should reject if ${filename} has no config in it`, async function () {
          const filepath = await writeConfig(projectDir, filename, content);
          await assert.rejects(readConfigFile(filepath), {
            message: `Config file at user-provided path ${filepath} does not contain any Appium configuration`,
          });
        });
      }

      it('should treat a blank file as empty', async function () {
        const filepath = await writeConfig(projectDir, '.appiumrc.yaml', '\n');
        assert.deepStrictEqual(await readConfigFile(filepath), {config: undefined, filepath, isEmpty: true});
      });
    });
  });
});
