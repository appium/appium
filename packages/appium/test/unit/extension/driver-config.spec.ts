import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {describe, it, beforeEach, before, after, mock} from 'node:test';

import {BaseDriver, errors, getResponseForW3CError} from '@appium/base-driver';
import type {DriverClass, DriverType, ExtensionType} from '@appium/types';
import type {ExtManifest} from 'appium/types/index.js';

import type {Manifest} from '../../../lib/extension/manifest/manifest.js';
import type {resetSchema as ResetSchemaFn} from '../../../lib/schema/index.js';
import {assertArrayIncludesDeep, resolveFixture} from '../../helpers.js';
import {applyExtensionMocks, initMocks, resetMockDefaults} from './mocks.js';
import type {InitMocksResult} from './mocks.js';

// `DriverConfig`/`Manifest` are re-imported dynamically (after mocks are registered, see
// `applyExtensionMocks` in mocks.ts), so their constructor types can't come from a normal value
// import; indexed access into the module's namespace type is the only way to spell them.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
type DriverConfig = ReturnType<(typeof import('../../../lib/extension/driver-config.js'))['DriverConfig']['create']>;
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
type ManifestClass = (typeof import('../../../lib/extension/manifest/manifest.js'))['Manifest'];

type ExtManifestWithSchema<ExtType extends ExtensionType> = ExtManifest<ExtType> & {
  schema: NonNullable<ExtManifest<ExtType>['schema']>;
};

interface DriverConfigConstructor {
  new (...args: never[]): DriverConfig;
  create(manifest: Manifest): DriverConfig;
  getInstance(manifest: Manifest): DriverConfig | undefined;
}

describe('DriverConfig', function () {
  let yamlFixture: string;
  let manifest: Manifest;
  let mocks: InitMocksResult;
  let Manifest: ManifestClass;
  let resetSchema: typeof ResetSchemaFn;
  let DriverConfig: DriverConfigConstructor;
  let importCounter = 0;

  // `t.mock.module()` registers once, against stable stub objects (see `resetMockDefaults`).
  // `driver-config.js` is re-imported fresh every test below (its internal, non-cache-busted
  // import of `extension-config.js` stays bound to a cached module instance across tests —
  // but that instance was linked against these same stub *objects*, whose *behavior* each
  // test reconfigures via `resetMockDefaults`/sinon, not by rebinding the module). The reason
  // we still re-import here rather than once in `before()`: `DriverConfig` keeps its own
  // WeakMap of Manifest -> DriverConfig, and re-importing gives each test a fresh one.
  //
  // `Manifest`/`resetSchema` are dynamically imported here too, rather than as static
  // top-level imports: `manifest.ts` itself statically imports `extension-config.js`, and a
  // *static* import of `Manifest` at the top of this file would resolve (and permanently bind
  // `extension-config.js` to the real, unmocked `resolveFrom`/`@appium/support`) before this
  // `before()` hook — and its `applyExtensionMocks()` call — ever runs.
  before(async function () {
    yamlFixture = await fs.readFile(resolveFixture('manifest', 'v3.yaml'), 'utf8');
    mocks = initMocks();
    applyExtensionMocks(mocks);
    ({Manifest} = await import('../../../lib/extension/manifest/manifest.js'));
    ({resetSchema} = await import('../../../lib/schema/index.js'));
  });

  after(function () {
    mock.reset();
  });

  beforeEach(async function () {
    manifest = Manifest.getInstance('/somewhere/');
    resetMockDefaults(mocks);
    mocks.MockAppiumSupport.fs.readFile.resolves(yamlFixture);
    const mod = await import(`../../../lib/extension/driver-config.js?t=${importCounter++}`);
    ({DriverConfig} = mod);
    resetSchema();
  });

  describe('class method', function () {
    describe('create()', function () {
      describe('when the DriverConfig is not yet associated with a Manifest', function () {
        it('should return a new DriverConfig', function () {
          const config = DriverConfig.create(manifest);
          assert.ok(config instanceof DriverConfig);
        });

        it('should be associated with the Manifest', function () {
          const config = DriverConfig.create(manifest);
          assert.strictEqual(config.manifest, manifest);
        });
      });

      describe('when the DriverConfig is associated with a Manifest', function () {
        beforeEach(function () {
          DriverConfig.create(manifest);
        });

        it('should throw', function () {
          assert.throws(
            () => DriverConfig.create(manifest),
            new RegExp(`Manifest with APPIUM_HOME ${manifest.appiumHome} already has a DriverConfig`, 'i'),
          );
        });
      });
    });

    describe('getInstance()', function () {
      describe('when the Manifest is not yet associated with a DriverConfig', function () {
        it('should return undefined', function () {
          assert.strictEqual(DriverConfig.getInstance(manifest), undefined);
        });
      });

      describe('when the Manifest is associated with a DriverConfig', function () {
        let driverConfig: DriverConfig;

        beforeEach(function () {
          driverConfig = DriverConfig.create(manifest);
        });

        it('should return the associated DriverConfig instance', function () {
          assert.strictEqual(DriverConfig.getInstance(manifest), driverConfig);
        });
      });
    });
  });

  describe('instance method', function () {
    describe('findMatchingDriver()', function () {
      let config: DriverConfig;
      const installedDriver: ExtManifest<DriverType> = {
        pkgName: 'appium-test-driver',
        automationName: 'Test',
        mainClass: 'TestDriver',
        platformNames: ['TestOS'],
        version: '1.0.0',
        installSpec: 'appium-test-driver',
        installType: 'npm',
        installPath: '/somewhere',
      };

      beforeEach(function () {
        config = DriverConfig.create(manifest);
        mocks.sandbox.stub(config, 'installedExtensions').get(() => ({test: installedDriver}));
      });

      for (const caps of [
        {automationName: 'Missing', platformName: 'TestOS'},
        {automationName: 'Test', platformName: 'UnsupportedOS'},
      ]) {
        it(`should return session not created when no driver supports ${JSON.stringify(caps)}`, async function () {
          const loadDriver = mocks.sandbox.stub(config, 'requireAsync');
          await assert.rejects(config.findMatchingDriver(caps), (err: unknown) => {
            assert.ok(err instanceof errors.SessionNotCreatedError);
            const [status, body] = getResponseForW3CError(err);
            assert.strictEqual(status, 500);
            assert.strictEqual(body.value.error, 'session not created');
            assert.match(body.value.message!, /Could not find a driver/);
            assert.ok(err.cause instanceof Error);
            return true;
          });
          assert.strictEqual(loadDriver.called, false);
        });
      }

      it('should retain the cause when the matching driver cannot be loaded', async function () {
        const cause = new Error('Cannot load driver module');
        mocks.sandbox.stub(config, 'requireAsync').rejects(cause);
        await assert.rejects(
          config.findMatchingDriver({automationName: 'Test', platformName: 'TestOS'}),
          (err: unknown) => {
            assert.ok(err instanceof errors.SessionNotCreatedError);
            assert.strictEqual(err.cause, cause);
            assert.match(err.message, /Cannot load driver module/);
            return true;
          },
        );
      });

      it('should report session not created when the driver class is missing', async function () {
        mocks.sandbox.stub(config, 'requireAsync').resolves(undefined);
        await assert.rejects(config.findMatchingDriver({automationName: 'Test', platformName: 'TestOS'}), {
          name: 'SessionNotCreatedError',
          message: /did not export a class/,
        });
      });

      it('should return a matching driver using case-insensitive names', async function () {
        mocks.sandbox.stub(config, 'requireAsync').resolves(BaseDriver as unknown as DriverClass);
        const result = await config.findMatchingDriver({automationName: 'test', platformName: 'testos'});
        assert.deepStrictEqual(result, {driver: BaseDriver, version: '1.0.0', driverName: 'test'});
      });

      for (const missing of ['platformName', 'automationName']) {
        it(`should retain input validation when ${missing} is missing`, async function () {
          const caps: Record<string, string> = {automationName: 'Test', platformName: 'TestOS'};
          delete caps[missing];
          await assert.rejects(config.findMatchingDriver(caps), {
            name: 'Error',
            message: new RegExp(`You must include an? ${missing} capability`),
          });
        });
      }
    });

    describe('extensionDesc()', function () {
      it('should return the description of the extension', function () {
        const config = DriverConfig.create(manifest);
        assert.strictEqual(
          config.extensionDesc('foo', {version: '1.0', automationName: 'bar'} as any),
          `foo@1.0 (automationName 'bar')`,
        );
      });
    });

    describe('getConfigProblems()', function () {
      let driverConfig: any;

      beforeEach(function () {
        driverConfig = DriverConfig.create(manifest);
      });

      describe('when provided no arguments', function () {
        it('should not throw, and should return a problem for both platformNames and automationName', function () {
          assert.deepStrictEqual(driverConfig.getConfigProblems(), [
            {err: 'Missing or incorrect supported platformNames list.', val: undefined},
            {err: 'Missing or incorrect automationName', val: undefined},
          ]);
        });
      });

      describe('property `platformNames`', function () {
        describe('when provided an object with no `platformNames` property', function () {
          it('should return an array having an associated problem', function () {
            assertArrayIncludesDeep(driverConfig.getConfigProblems({}), {
              err: 'Missing or incorrect supported platformNames list.',
              val: undefined,
            });
          });
        });

        describe('when provided an object with an empty `platformNames` property', function () {
          it('should return an array having an associated problem', function () {
            assertArrayIncludesDeep(driverConfig.getConfigProblems({platformNames: []}), {
              err: 'Empty platformNames list.',
              val: [],
            });
          });
        });

        describe('when provided an object with a non-array `platformNames` property', function () {
          it('should return an array having an associated problem', function () {
            assertArrayIncludesDeep(driverConfig.getConfigProblems({platformNames: 'foo'}), {
              err: 'Missing or incorrect supported platformNames list.',
              val: 'foo',
            });
          });
        });

        describe('when provided a non-empty array containing a non-string item', function () {
          it('should return an array having an associated problem', function () {
            assertArrayIncludesDeep(driverConfig.getConfigProblems({platformNames: ['a', 1]}), {
              err: 'Incorrectly formatted platformName.',
              val: 1,
            });
          });
        });
      });

      describe('property `automationName`', function () {
        describe('when provided an object with a missing `automationName` property', function () {
          it('should return an array having an associated problem', function () {
            assertArrayIncludesDeep(driverConfig.getConfigProblems({}), {
              err: 'Missing or incorrect automationName',
              val: undefined,
            });
          });
        });
        describe('when provided a conflicting automationName', function () {
          it('should return an array having an associated problem', function () {
            driverConfig.getConfigProblems({automationName: 'foo'});
            assertArrayIncludesDeep(driverConfig.getConfigProblems({automationName: 'foo'}), {
              err: 'Multiple drivers claim support for the same automationName',
              val: 'foo',
            });
          });
        });

        describe('when two unrelated entries both lack `automationName`', function () {
          it('should not flag them as duplicates of each other', function () {
            driverConfig.getConfigProblems({platformNames: ['a']});
            const problems = driverConfig.getConfigProblems({platformNames: ['b']});
            assert.ok(
              !problems.some(
                (problem: any) => problem.err === 'Multiple drivers claim support for the same automationName',
              ),
            );
          });
        });
      });

      describe('when the extension data is not an object at all (e.g. a corrupted manifest entry)', function () {
        it('should return a problem for both platformNames and automationName', function () {
          assert.deepStrictEqual(driverConfig.getConfigProblems('garbage'), [
            {err: 'Missing or incorrect supported platformNames list.', val: undefined},
            {err: 'Missing or incorrect automationName', val: undefined},
          ]);
        });
      });

      describe('when the extension data is `null` (e.g. an empty YAML value for a manifest entry)', function () {
        it('should not throw', function () {
          assert.doesNotThrow(() => driverConfig.getConfigProblems(null));
        });

        it('should return a problem for both platformNames and automationName', function () {
          assert.deepStrictEqual(driverConfig.getConfigProblems(null), [
            {err: 'Missing or incorrect supported platformNames list.', val: undefined},
            {err: 'Missing or incorrect automationName', val: undefined},
          ]);
        });
      });
    });

    describe('getProblems() and getWarnings()', function () {
      for (const {desc, extData} of [
        {desc: '`null` (e.g. an empty YAML value for a manifest entry)', extData: null},
        {desc: 'an array (e.g. a YAML list for a manifest entry)', extData: []},
      ]) {
        describe(`when the extension data is ${desc}`, function () {
          let driverConfig: any;

          beforeEach(function () {
            driverConfig = DriverConfig.create(manifest);
          });

          it('should report the entry as invalid', async function () {
            assert.deepStrictEqual(await driverConfig.getProblems('broken', extData), [
              {
                err: 'Invalid or missing `version` field in my `package.json` and/or `extensions.yaml` (must be a string)',
                val: undefined,
              },
              {
                err: 'Invalid or missing `name` field in my `package.json` and/or `extensions.yaml` (must be a string)',
                val: undefined,
              },
              {
                err: 'Invalid or missing `appium.mainClass` field in my `package.json` and/or `mainClass` field in `extensions.yaml` (must be a string)',
                val: undefined,
              },
              {err: 'Missing or incorrect supported platformNames list.', val: undefined},
              {err: 'Missing or incorrect automationName', val: undefined},
            ]);
          });

          it('should not return warnings', async function () {
            assert.deepStrictEqual(await driverConfig.getWarnings('broken', extData), []);
          });
        });
      }
    });

    describe('getSchemaProblems()', function () {
      let driverConfig: any;

      beforeEach(function () {
        driverConfig = DriverConfig.create(manifest);
      });

      describe('when provided an object with a defined non-string `schema` property', function () {
        it('should return an array having an associated problem', async function () {
          const problems = await driverConfig.getSchemaProblems({schema: []});
          assertArrayIncludesDeep(problems, {
            err: 'Incorrectly formatted schema field; must be a path to a schema file or a schema object.',
            val: [],
          });
        });
      });

      describe('when provided a string `schema` property', function () {
        describe('when the property ends in an unsupported extension', function () {
          it('should return an array having an associated problem', async function () {
            const problems = await driverConfig.getSchemaProblems({schema: 'selenium.java'});
            assertArrayIncludesDeep(problems, {
              err: 'Schema file has unsupported extension. Allowed: .json, .js, .cjs',
              val: 'selenium.java',
            });
          });
        });

        describe('when the property contains a supported extension', function () {
          describe('when the property as a path cannot be found', function () {
            it('should return an array having an associated problem', async function () {
              const problems = await driverConfig.getSchemaProblems(
                {
                  pkgName: 'doop',
                  schema: 'herp.json',
                },
                'foo',
              );
              assert.match(problems[0].err, /Unable to register schema at path herp\.json/i);
            });
          });

          describe('when the property as a path is found', function () {
            beforeEach(function () {
              mocks.MockResolveFrom.resolves(resolveFixture('driver-schema.js'));
            });

            it('should return an empty array', async function () {
              const problems = await driverConfig.getSchemaProblems(
                {
                  pkgName: 'whatever',
                  schema: 'driver-schema.js',
                },
                'foo',
              );
              assert.strictEqual(problems.length, 0);
            });
          });
        });
      });
    });

    describe('readExtensionSchema()', function () {
      let driverConfig: DriverConfig;
      let extData: ExtManifestWithSchema<DriverType>;

      const extName = 'stuff';

      beforeEach(function () {
        extData = {
          pkgName: 'some-pkg',
          schema: 'driver-schema.js',
          automationName: 'foo',
          mainClass: 'Gargle',
          platformNames: ['barnyard'],
          version: '1.0.0',
          installSpec: 'some-pkg',
          installType: 'npm',
          installPath: '/somewhere',
        };
        mocks.MockResolveFrom.resolves(resolveFixture('driver-schema.js'));
        driverConfig = DriverConfig.create(manifest);
      });

      describe('when the extension data is missing `schema`', function () {
        it('should throw', async function () {
          delete (extData as {schema?: string}).schema;
          await assert.rejects(driverConfig.readExtensionSchema(extName, extData), {
            name: 'TypeError',
            message: /why is this function being called/i,
          });
        });
      });

      describe('when the extension schema has already been registered (with the same schema)', function () {
        it('should not throw', async function () {
          await driverConfig.readExtensionSchema(extName, extData);
          await assert.doesNotReject(driverConfig.readExtensionSchema(extName, extData));
        });
      });

      describe('when the extension schema has not yet been registered', function () {
        it('should resolve and load the extension schema file', async function () {
          await driverConfig.readExtensionSchema(extName, extData);

          // we don't have access to the schema registration cache directly, so this is as close as we can get.
          assert.strictEqual(mocks.MockResolveFrom.calledOnce, true);
        });
      });
    });
  });
});
