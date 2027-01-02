import assert from 'node:assert/strict';
import * as realFs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, beforeEach, afterEach, before, after, mock} from 'node:test';

import * as YAML from 'yaml';

import {CURRENT_SCHEMA_REV, DRIVER_TYPE} from '../../../lib/constants.js';
import {APPIUM_VER} from '../../../lib/helpers/build.js';
import {FAKE_DRIVER_DIR, PROJECT_ROOT} from '../../helpers.js';
import {applyExtensionMocks, initMocks, resetMockDefaults} from './mocks.js';
import type {InitMocksResult, MockAppiumSupport, MockNpm} from './mocks.js';

describe('ExtensionConfig', function () {
  let mocks: InitMocksResult;
  let MockAppiumSupport: MockAppiumSupport;
  let MockNpm: MockNpm;
  let ExtensionConfig: any;
  let Manifest: any;
  let resolveEsmEntryPoint: any;
  let importCounter = 0;

  // See the comment on `applyExtensionMocks` in mocks.ts: `ExtensionConfig`/`Manifest` are
  // dynamically re-imported fresh every test (cache-busted) — both need fresh module-level
  // state per test (`Manifest.getInstance` is memoized per module instance) — while their
  // shared dependencies stay bound to these same (reconfigurable) mock objects.
  before(function () {
    mocks = initMocks();
    MockAppiumSupport = mocks.MockAppiumSupport;
    MockNpm = mocks.MockNpm;
    applyExtensionMocks(mocks);
  });

  after(function () {
    mock.reset();
  });

  beforeEach(async function () {
    resetMockDefaults(mocks);
    MockAppiumSupport = mocks.MockAppiumSupport;
    MockNpm = mocks.MockNpm;
    const extensionConfigMod = await import(`../../../lib/extension/extension-config.js?t=${importCounter++}`);
    ({ExtensionConfig, resolveEsmEntryPoint} = extensionConfigMod);
    const manifestMod = await import(`../../../lib/extension/manifest/manifest.js?t=${importCounter++}`);
    ({Manifest} = manifestMod);
  });

  afterEach(function () {
    // avoids a warning about too many listeners, caused by an exit handler in base-driver
    process.removeAllListeners('exit');
  });

  describe('ESM module resolution', function () {
    it('resolves a default condition when other conditions do not match', function () {
      assert.equal(resolveEsmEntryPoint({'.': {browser: './browser.js', default: './default.js'}}), './default.js');
    });

    it('respects the declaration order of import and default conditions', function () {
      assert.equal(resolveEsmEntryPoint({default: './default.js', import: './import.js'}), './default.js');
      assert.equal(resolveEsmEntryPoint({import: './import.js', default: './default.js'}), './import.js');
    });

    it('resolves nested default conditions', function () {
      assert.equal(resolveEsmEntryPoint({'.': {import: {default: './entry.js'}}}), './entry.js');
    });

    it('resolves ESM entry point with simple export', function () {
      assert.strictEqual(resolveEsmEntryPoint('./index.js'), './index.js');
    });

    it('resolves ESM entry point with dot export', function () {
      assert.strictEqual(resolveEsmEntryPoint({'.': './index.js'}), './index.js');
    });

    it('resolves ESM entry point with import export', function () {
      assert.strictEqual(resolveEsmEntryPoint({import: './index.js'}), './index.js');
    });

    it('resolves ESM entry point with complex import export', function () {
      assert.strictEqual(
        resolveEsmEntryPoint({
          '.': {import: './index.js'},
        }),
        './index.js',
      );
    });
  });

  describe('instance method', function () {
    let config: any;
    let extData: any;

    beforeEach(function () {
      config = new ExtensionConfig(DRIVER_TYPE, new Manifest('/some/path'));
      extData = {
        version: '1.0.0',
        automationName: 'Derp',
        mainClass: 'SomeClass',
        pkgName: 'derp',
        platformNames: ['dogs', 'cats'],
        installSpec: 'derp',
        installType: 'npm',
        appiumVersion: APPIUM_VER,
      };
      config.addExtension(extData.pkgName, extData);
    });

    describe('getGenericConfigProblems()', function () {
      describe('when there are no problems with the extension data', function () {
        it('should return an empty array', function () {
          assert.strictEqual(config.getGenericConfigProblems(extData, extData.pkgName).length, 0);
        });
      });

      describe('when the extension data is missing a "pkgName" field', function () {
        let pkgName: string;
        beforeEach(function () {
          ({pkgName} = extData);
          delete extData.pkgName;
        });

        it('should return a problem', function () {
          assert.deepStrictEqual(config.getGenericConfigProblems(extData, pkgName), [
            {
              err: 'Invalid or missing `name` field in my `package.json` and/or `extensions.yaml` (must be a string)',
              val: undefined,
            },
          ]);
        });
      });

      describe('when the extension data is missing a "version" field', function () {
        beforeEach(function () {
          delete extData.version;
        });

        it('should return a problem', function () {
          assert.deepStrictEqual(config.getGenericConfigProblems(extData, extData.pkgName), [
            {
              err: 'Invalid or missing `version` field in my `package.json` and/or `extensions.yaml` (must be a string)',
              val: undefined,
            },
          ]);
        });
      });

      describe('when the extension data is missing a "appium.mainClass" field', function () {
        beforeEach(function () {
          delete extData.mainClass;
        });

        it('should return a problem', function () {
          assert.deepStrictEqual(config.getGenericConfigProblems(extData, extData.pkgName), [
            {
              err: 'Invalid or missing `appium.mainClass` field in my `package.json` and/or `mainClass` field in `extensions.yaml` (must be a string)',
              val: undefined,
            },
          ]);
        });
      });

      describe('when the extension data is not an object at all (e.g. a corrupted manifest entry)', function () {
        it('should return a problem for every required field', function () {
          assert.deepStrictEqual(config.getGenericConfigProblems('garbage' as any, 'derp'), [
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
          ]);
        });
      });
    });

    describe('getGenericConfigWarnings()', function () {
      let extData: any;
      let config: any;

      beforeEach(async function () {
        const manifest = Manifest.getInstance('/some/path');
        extData = {
          version: '1.0.0',
          automationName: 'Derp',
          mainClass: 'SomeClass',
          pkgName: 'derp',
          platformNames: ['dogs', 'cats'],
          installSpec: 'derp',
          installType: 'npm',
          appiumVersion: APPIUM_VER,
        };
        manifest.setExtension(DRIVER_TYPE, extData.pkgName, extData);
        config = new ExtensionConfig(DRIVER_TYPE, manifest);
        const {listExtensionData} = await import('../../../lib/cli/extension.js');
        config.setListProvider(listExtensionData);
      });

      describe('when the extension data is missing an `installSpec` field', function () {
        beforeEach(function () {
          delete extData.installSpec;
        });

        it('should resolve w/ an appropriate warning', async function () {
          assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
            `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) has 1 invalid or missing field ("installSpec") in \`extensions.yaml\`; this may cause upgrades done via the \`appium\` CLI tool to fail. Please reinstall with \`appium driver uninstall ${extData.pkgName}\` and \`appium driver install ${extData.pkgName}\` to attempt a fix.`,
          ]);
        });
      });

      describe('when the extension data is missing an `installType` field', function () {
        beforeEach(function () {
          delete extData.installType;
        });

        it('should resolve w/ an appropriate warning', async function () {
          assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
            `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) has 1 invalid or missing field ("installType") in \`extensions.yaml\`; this may cause upgrades done via the \`appium\` CLI tool to fail. Please reinstall with \`appium driver uninstall ${extData.pkgName}\` and \`appium driver install ${extData.pkgName}\` to attempt a fix.`,
          ]);
        });
      });

      describe('when the extension data is missing both `installType` and `installSpec` fields', function () {
        beforeEach(function () {
          delete extData.installType;
          delete extData.installSpec;
        });

        it('should resolve w/ an appropriate warning', async function () {
          assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
            `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) has 2 invalid or missing fields ("installSpec", "installType") in \`extensions.yaml\`; this may cause upgrades done via the \`appium\` CLI tool to fail. Please reinstall with \`appium driver uninstall ${extData.pkgName}\` and \`appium driver install ${extData.pkgName}\` to attempt a fix.`,
          ]);
        });
      });

      describe('when the extension data is missing an `appiumVersion` field', function () {
        beforeEach(function () {
          delete extData.appiumVersion;
        });

        describe('when an upgrade is not available', function () {
          beforeEach(function () {
            MockNpm.getLatestSafeUpgradeVersion.resolves(null);
            MockNpm.getLatestVersion.resolves(null);
          });
          it('should resolve w/ an appropriate warning', async function () {
            assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
              `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) may be incompatible with the current version of Appium (v${APPIUM_VER}) due to an invalid or missing peer dependency on Appium. Please ask the developer of \`${extData.pkgName}\` to add a peer dependency on \`^appium@${APPIUM_VER}\`.`,
            ]);
          });
        });

        describe('when an upgrade is available', function () {
          let updateVersion: string;

          beforeEach(function () {
            updateVersion = '1.1.0';
            MockNpm.getLatestVersion.resolves(updateVersion);
            MockNpm.getLatestSafeUpgradeVersion.resolves(updateVersion);
          });

          it('should resolve w/ an appropriate warning', async function () {
            assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
              `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) may be incompatible with the current version of Appium (v${APPIUM_VER}) due to an invalid or missing peer dependency on Appium. A newer version of \`${extData.pkgName}\` is available; please attempt to upgrade "${extData.pkgName}" to v${updateVersion} or newer.`,
            ]);
          });
        });
      });

      describe('list data cache', function () {
        it('is not overwritten by a replaced provider that finishes loading later', async function () {
          let resolveOld!: (list: object) => void;
          const oldProvider = () => new Promise<object>((resolve) => (resolveOld = resolve));
          const newProvider = mock.fn(async () => ({[extData.pkgName]: {installed: true, updateVersion: 'new'}}));
          config.setListProvider(oldProvider);
          const pendingOld = config.getListData();
          config.setListProvider(newProvider);
          const fromNew = await config.getListData();
          resolveOld({[extData.pkgName]: {installed: true, updateVersion: 'old'}});
          await pendingOld;
          assert.deepEqual(await config.getListData(), fromNew);
          assert.equal(newProvider.mock.callCount(), 1);
        });

        it('does not cache a failed load', async function () {
          let calls = 0;
          const provider = mock.fn(async () => {
            if (++calls === 1) {
              throw new Error('offline');
            }
            return {};
          });
          config.setListProvider(provider);
          await assert.rejects(config.getListData(), /offline/);
          assert.deepEqual(await config.getListData(), {});
          assert.equal(provider.mock.callCount(), 2);
        });
      });

      describe('without a list provider', function () {
        it('still warns about an incompatible peer dependency', async function () {
          extData.appiumVersion = '1.9.9';
          config.setListProvider(undefined);
          const [warning] = await config.getGenericConfigWarnings(extData, extData.pkgName);
          assert.match(warning, /due to its peer dependency on Appium 1\.9\.9\. Please install a compatible version/);
        });

        it('does not look for an upgrade', async function () {
          delete extData.appiumVersion;
          MockNpm.getLatestVersion.resolves('1.1.0');
          MockNpm.getLatestSafeUpgradeVersion.resolves('1.1.0');
          config.setListProvider(undefined);
          const [warning] = await config.getGenericConfigWarnings(extData, extData.pkgName);
          assert.match(warning, /Please ask the developer of `derp` to add a peer dependency/);
        });
      });

      describe('when the extension data has an `appiumVersion` field which does not satisfy the current version of Appium', function () {
        beforeEach(function () {
          extData.appiumVersion = '1.9.9';
        });

        describe('when an upgrade is available', function () {
          let updateVersion: string;

          beforeEach(function () {
            updateVersion = '1.1.0';
            MockNpm.getLatestVersion.resolves(updateVersion);
            MockNpm.getLatestSafeUpgradeVersion.resolves(updateVersion);
          });

          it('should resolve w/ an appropriate warning', async function () {
            assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
              `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) may be incompatible with the current version of Appium (v${APPIUM_VER}) due to its peer dependency on Appium ${extData.appiumVersion}. Try to upgrade \`${extData.pkgName}\` to v${updateVersion} or newer.`,
            ]);
          });
        });

        describe('when no upgrade is available', function () {
          beforeEach(function () {
            MockAppiumSupport.util.compareVersions.returns(false);
            MockNpm.getLatestSafeUpgradeVersion.resolves(null);
            MockNpm.getLatestVersion.resolves(null);
          });
          it('should resolve w/ an appropriate warning', async function () {
            assert.deepStrictEqual(await config.getGenericConfigWarnings(extData, extData.pkgName), [
              `Driver "${extData.pkgName}" (package \`${extData.pkgName}\`) may be incompatible with the current version of Appium (v${APPIUM_VER}) due to its peer dependency on Appium ${extData.appiumVersion}. Please install a compatible version of the driver.`,
            ]);
          });
        });
      });
    });

    describe('_validate()', function () {
      // `_validate()` no longer prints directly (see `printValidationSummary()`): it only
      // records a summary, so callers can render it via whatever sink fits their own output
      // context (a JSON-mode-aware CLI console, the server's Winston-backed logger, etc.).
      function createSink() {
        return {warn: mocks.sandbox.stub(), error: mocks.sandbox.stub()};
      }

      describe('when there is a single warning', function () {
        beforeEach(function () {
          mocks.sandbox.stub(config, 'getProblems').resolves([]);
          mocks.sandbox.stub(config, 'getWarnings').resolves([{err: 'some warning', val: 'whatever'}]);
        });

        it('should record and print a warning count of 1', async function () {
          await config._validate({foo: {}});
          const sink = createSink();
          config.printValidationSummary(sink);
          assert.strictEqual(
            sink.warn.calledWith(
              'Appium encountered 1 warning while validating drivers found in manifest /some/path/extensions.yaml',
            ),
            true,
          );
        });
      });

      describe('when there is a single error', function () {
        beforeEach(function () {
          mocks.sandbox.stub(config, 'getProblems').resolves([{err: 'some warning', val: 'whatever'}]);
          mocks.sandbox.stub(config, 'getWarnings').resolves([]);
        });

        it('should record and print an error count of 1', async function () {
          await config._validate({foo: {}});
          const sink = createSink();
          config.printValidationSummary(sink);
          assert.strictEqual(
            sink.error.calledWith(
              'Appium encountered 1 error while validating drivers found in manifest /some/path/extensions.yaml',
            ),
            true,
          );
        });
      });

      describe('printValidationSummary()', function () {
        it('does nothing when there is nothing to report', function () {
          const sink = createSink();
          config.printValidationSummary(sink);
          assert.strictEqual(sink.warn.called, false);
          assert.strictEqual(sink.error.called, false);
        });

        it('clears the summary so it is not printed twice', async function () {
          mocks.sandbox.stub(config, 'getProblems').resolves([]);
          mocks.sandbox.stub(config, 'getWarnings').resolves([{err: 'some warning', val: 'whatever'}]);
          await config._validate({foo: {}});
          config.printValidationSummary(createSink());
          const sink = createSink();
          config.printValidationSummary(sink);
          assert.strictEqual(sink.warn.called, false);
        });
      });
    });

    describe('require()', function () {
      it('loads an ESM extension exposing only a default export condition', async function () {
        const root = await realFs.mkdtemp(path.join(os.tmpdir(), 'appium-default-export-'));
        try {
          const packageJson = {type: 'module', exports: {'.': {default: './entry.js'}}};
          const packageJsonPath = path.join(root, 'package.json');
          await realFs.writeFile(packageJsonPath, JSON.stringify(packageJson));
          await realFs.writeFile(path.join(root, 'entry.js'), 'export class DefaultDriver {}');
          config.installedExtensions.default = {pkgName: 'default-driver', mainClass: 'DefaultDriver'};
          mocks.sandbox.stub(config, 'getInstallPath').returns(root);
          MockAppiumSupport.fs.readFile.withArgs(packageJsonPath, 'utf8').resolves(JSON.stringify(packageJson));
          MockAppiumSupport.fs.exists.withArgs(path.join(root, 'entry.js')).resolves(true);

          assert.equal((await config.requireAsync('default')).name, 'DefaultDriver');
        } finally {
          await realFs.rm(root, {recursive: true, force: true});
        }
      });

      beforeEach(function () {
        // the `ExtensionConfig` instance doesn't know about fake driver, since it hasn't been
        // loaded yet.  all we need for the purposes of the `require()` function is a `mainClass`, so
        // here we go.
        config.installedExtensions.fake = {pkgName: 'flotsam', mainClass: 'Jetsam'};
      });

      describe('when the extension is not actually installed', function () {
        it('should throw', async function () {
          await assert.rejects(config.requireAsync('fake'), /cannot find module/i);
        });
      });

      describe('when the extension does not export its main class', function () {
        beforeEach(function () {
          // since we can't easily mock `require.resolve()` and `require()`, we need to use a real thing.
          // that real thing will be `@appium/fake-driver`.
          // ()`config.appiumHome` is stubbed already, so we can't just run `getInstallPath` as-is)
          mocks.sandbox.stub(config, 'getInstallPath').returns(FAKE_DRIVER_DIR);
        });
        it('should throw', async function () {
          await assert.rejects(config.requireAsync('fake'), /cannot find module/i);
        });
      });

      describe('when extension is installed and correctly exports its main class', function () {
        const pluginModuleRoot = path.join(PROJECT_ROOT, 'packages', 'relaxed-caps-plugin');
        const packageJsonPath = path.join(pluginModuleRoot, 'package.json');
        const entryPointPath = path.join(pluginModuleRoot, 'build', 'lib', 'index.js');

        beforeEach(function () {
          config.installedExtensions['relaxed-caps'] = {
            mainClass: 'RelaxedCapsPlugin',
          };
          mocks.sandbox.stub(config, 'getInstallPath').returns(pluginModuleRoot);
          // _resolveExtension reads package.json and uses manifest.main; delegate to real fs for this path
          MockAppiumSupport.fs.readFile
            .withArgs(packageJsonPath, 'utf8')
            .callsFake(async () => (await import('node:fs/promises')).readFile(packageJsonPath, 'utf8'));
          MockAppiumSupport.fs.exists.withArgs(entryPointPath).resolves(true);
        });

        it('should return the class by loading from the manifest main entry point', async function () {
          // `packages/appium` has no dependency on `@appium/relaxed-caps-plugin`, so a literal
          // specifier here would make tsc try (and fail) to resolve its type declarations; a
          // non-literal specifier keeps this dynamic import untyped, like `require()` used to be.
          const relaxedCapsPluginSpecifier = '@appium/relaxed-caps-plugin';
          assert.strictEqual(
            await config.requireAsync('relaxed-caps'),
            (await import(relaxedCapsPluginSpecifier)).RelaxedCapsPlugin,
          );
        });

        it('should load the class if the package.json has a BOM', async function () {
          const contents = await realFs.readFile(packageJsonPath, 'utf8');
          MockAppiumSupport.fs.readFile.withArgs(packageJsonPath, 'utf8').resolves(`\uFEFF${contents}`);
          assert.strictEqual((await config.requireAsync('relaxed-caps')).name, 'RelaxedCapsPlugin');
        });
      });

      // `entryPointFullPath` is real-CJS/real-ESM specific — Node's `import()` delegates to the
      // CJS loader for a plain CJS entry point, which caches by resolved filename and ignores
      // any query string; a genuinely ESM entry point instead has no public cache-eviction API
      // at all. Both fixtures are written to a real temp dir each test, since every package in
      // this repo is ESM-only now and there's no longer a real CJS extension to reuse.
      describe('when APPIUM_RELOAD_EXTENSIONS is set', function () {
        let tmpDir: string;
        const prevReloadEnv = process.env.APPIUM_RELOAD_EXTENSIONS;

        beforeEach(async function () {
          tmpDir = await realFs.mkdtemp(path.join(os.tmpdir(), 'appium-reload-test-'));
          process.env.APPIUM_RELOAD_EXTENSIONS = '1';
        });

        afterEach(async function () {
          if (prevReloadEnv === undefined) {
            delete process.env.APPIUM_RELOAD_EXTENSIONS;
          } else {
            process.env.APPIUM_RELOAD_EXTENSIONS = prevReloadEnv;
          }
          await realFs.rm(tmpDir, {recursive: true, force: true});
        });

        async function writeFixtureAndRequireTwice(extName: string, packageJson: object, entrySource: string) {
          const packageJsonPath = path.join(tmpDir, 'package.json');
          const entryPointPath = path.join(tmpDir, 'index.js');
          await realFs.writeFile(packageJsonPath, JSON.stringify(packageJson));
          await realFs.writeFile(entryPointPath, entrySource);

          config.installedExtensions[extName] = {mainClass: 'Thing'};
          mocks.sandbox.stub(config, 'getInstallPath').returns(tmpDir);
          MockAppiumSupport.fs.readFile
            .withArgs(packageJsonPath, 'utf8')
            .callsFake(async () => JSON.stringify(packageJson));
          MockAppiumSupport.fs.exists.withArgs(entryPointPath).resolves(true);
          MockAppiumSupport.fs.realpath.withArgs(entryPointPath).callsFake(async () => realFs.realpath(entryPointPath));

          const Class1 = (await config.requireAsync(extName)) as {marker: number};
          const Class2 = (await config.requireAsync(extName)) as {marker: number};
          return [Class1.marker, Class2.marker] as const;
        }

        it('should reevaluate a CJS extension entry point on each call', async function () {
          const [marker1, marker2] = await writeFixtureAndRequireTwice(
            'cjs-reload-fixture',
            {name: 'cjs-reload-fixture', main: 'index.js'},
            'class Thing {}\nThing.marker = Math.random();\nmodule.exports = {Thing};\n',
          );
          assert.notStrictEqual(marker1, marker2);
        });

        it('should reevaluate an ESM extension entry point on each call', async function () {
          const [marker1, marker2] = await writeFixtureAndRequireTwice(
            'esm-reload-fixture',
            {name: 'esm-reload-fixture', type: 'module', main: 'index.js'},
            'export class Thing {}\nThing.marker = Math.random();\n',
          );
          assert.notStrictEqual(marker1, marker2);
        });
      });
    });

    describe('installedExtensions', function () {
      it('reflects the manifest live, including after a reload replaces the underlying data', async function () {
        assert.deepStrictEqual(config.installedExtensions, {[extData.pkgName]: extData});

        MockAppiumSupport.fs.readFile.resolves(
          YAML.stringify({
            drivers: {fake: {pkgName: '@appium/fake-driver', version: '1.0.0', mainClass: 'FakeDriver'}},
            plugins: {},
            schemaRev: CURRENT_SCHEMA_REV,
          }),
        );
        // `read()` replaces the manifest's whole in-memory data object; a plain field captured
        // at construction time (the old implementation) would keep pointing at the pre-reload one.
        await config.manifest.read();

        assert.deepStrictEqual(Object.keys(config.installedExtensions), ['fake']);
      });
    });
  });
});
