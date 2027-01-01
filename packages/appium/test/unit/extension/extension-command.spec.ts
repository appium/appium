import assert from 'node:assert/strict';
import type {ChildProcess} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {Writable} from 'node:stream';
import {describe, it, beforeEach, afterEach, before, after, mock} from 'node:test';

import * as support from '@appium/support';
import {fs} from '@appium/support';
import type {AppiumLogger} from '@appium/types';
import type {ExtManifest} from 'appium/types/index.js';
import * as semver from 'semver';
import type {SinonSandbox, SinonSpy, SinonStub} from 'sinon';
import sinon from 'sinon';

import DriverCliCommand from '../../../lib/cli/driver-command.js';
import {ExtensionCliCommand} from '../../../lib/cli/extension-command.js';
import type {
  ExtensionConfig,
  injectAppiumSymlinks as injectAppiumSymlinksStatic,
} from '../../../lib/cli/extension-command.js';
import PluginCliCommand from '../../../lib/cli/plugin-command.js';
import {DriverConfig} from '../../../lib/extension/driver-config.js';
import {Manifest} from '../../../lib/extension/manifest/manifest.js';
import {PluginConfig} from '../../../lib/extension/plugin-config.js';
import {appiumPackageRoot, npm} from '../../../lib/utils/index.js';
import {FAKE_DRIVER_DIR} from '../../helpers.js';

/**
 * Relative path from actual `package.json` of `FakeDriver` for the `fake-stdin` script
 */
const FAKE_STDIN_SCRIPT = JSON.parse(readFileSync(path.join(FAKE_DRIVER_DIR, 'package.json'), 'utf8')).appium.scripts[
  'fake-stdin'
];

let sandbox: SinonSandbox;

describe('ExtensionCommand', function () {
  const asExtensionConfig = (value: unknown): ExtensionConfig<any> => value as ExtensionConfig<any>;

  describe('method', function () {
    let ec: ExtensionCliCommand;
    class TestExtensionCommand extends ExtensionCliCommand {
      protected override getPostInstallText(): string {
        return '';
      }

      protected override validateExtensionFields(): void {}
    }

    beforeEach(function () {
      sandbox = sinon.createSandbox();
      const driverConfig = DriverConfig.create(sandbox.createStubInstance(Manifest));
      ec = new TestExtensionCommand({config: driverConfig, json: false});
    });

    afterEach(function () {
      sandbox.verify();
      sandbox.restore();
    });

    describe('_runUnbuffered()', function () {
      // this test is low value and mostly just asserts that `child_process.spawn()` works.
      // the problem is that because `_run()` returns a `Promise`, a caller cannot reach the
      // underlying `ChildProcess` instance.
      // something like `execa` could work around this because it returns a frankenstein of a
      // `Promise` + `ChildProcess`, but I didn't want to add the dep.
      it('should respond to stdin', async function () {
        // we have to fake writing to STDIN because this is an automated test, after all.
        const proc = (ec as any)._runUnbuffered(FAKE_DRIVER_DIR, FAKE_STDIN_SCRIPT, [], {
          stdio: ['pipe', 'inherit', 'inherit'],
        }) as ChildProcess;

        const exitPromise = new Promise<void>((resolve, reject) => {
          proc.once('exit', (code: number | null) => {
            try {
              assert.strictEqual(code, 0);
              resolve();
            } catch (err) {
              reject(err);
            }
          });
        });

        // TS does not understand that `proc.stdin` is not `null`, because it is only a `Writable`
        // if STDIN is piped from the parent. The pipe buffers the input until the child reads it.
        const stdin = proc.stdin as Writable;
        stdin.write('\n');
        stdin.end();

        await exitPromise;
      });
    });
  });

  for (const type of ['driver', 'plugin'] as const) {
    describe(`installed ${type} names`, function () {
      const commands = ['uninstall', 'update', 'run', 'doctor'] as const;
      type Command = (typeof commands)[number];
      const pkgName = `appium-test-${type}`;
      const scopedPkgName = `@example/${pkgName}`;
      const appiumHome = path.resolve('appium-home-for-test');
      let ec: ExtensionCliCommand;
      let config: DriverConfig | PluginConfig;
      let installedExtensions: Record<string, ExtManifest<'driver'>>;
      let uninstallStub: SinonStub;
      let removeStub: SinonStub;
      let checkUpdateStub: SinonStub;
      let updateStub: SinonStub;
      let getInstallPathSpy: SinonSpy;
      let existsStub: SinonStub;
      let readFileStub: SinonStub;

      function extension(packageName: string): ExtManifest<'driver'> {
        return {
          pkgName: packageName,
          version: '1.0.0',
          installType: 'npm',
          installSpec: packageName,
          installPath: path.join(appiumHome, 'node_modules', packageName),
          mainClass: 'TestExtension',
          automationName: 'Test',
          platformNames: ['Test'],
          scripts: {sample: 'scripts/sample.js'},
        };
      }

      function invoke(command: Command, name: string): Promise<unknown> {
        return ec.execute({[`${type}Command`]: command, [type]: name, unsafe: false});
      }

      async function assertHandles(command: Command, input: string, expectedName: string): Promise<void> {
        const expected = config.installedExtensions[expectedName];
        const result = await invoke(command, input);
        switch (command) {
          case 'uninstall':
            sinon.assert.calledOnceWithExactly(uninstallStub, appiumHome, expected.pkgName);
            sinon.assert.calledOnceWithExactly(removeStub, expectedName);
            assert.strictEqual(result, config.installedExtensions);
            break;
          case 'update':
            sinon.assert.calledOnceWithExactly(checkUpdateStub, expectedName);
            sinon.assert.calledOnceWithExactly(updateStub, expectedName, '1.1.0');
            assert.deepStrictEqual(result, {
              updates: {[expectedName]: {from: '1.0.0', to: '1.1.0'}},
              errors: {},
            });
            break;
          case 'run':
            sinon.assert.calledOnceWithExactly(getInstallPathSpy, expectedName);
            sinon.assert.calledOnceWithExactly(existsStub, path.join(expected.installPath, 'scripts/sample.js'));
            assert.deepStrictEqual(result, {});
            break;
          case 'doctor':
            sinon.assert.calledOnceWithExactly(getInstallPathSpy, expectedName);
            sinon.assert.calledOnceWithExactly(readFileStub, path.join(expected.installPath, 'package.json'), 'utf8');
            assert.strictEqual(result, 0);
            break;
        }
      }

      beforeEach(function () {
        sandbox = sinon.createSandbox();
        const manifest = sandbox.createStubInstance(Manifest);
        sandbox.stub(manifest, 'appiumHome').get(() => appiumHome);
        installedExtensions = {};
        manifest.getExtensionData.returns(installedExtensions);
        if (type === 'driver') {
          config = DriverConfig.create(manifest);
          ec = new DriverCliCommand({config, json: true});
        } else {
          config = PluginConfig.create(manifest);
          ec = new PluginCliCommand({config, json: true});
        }
        // avoids the decorated-message symbol prefix that would break the exact-string assertions below
        (ec as any).log = {
          decorate: (message: string) => message,
          log: sandbox.stub(),
          ok: sandbox.stub(),
          info: sandbox.stub(),
          warn: sandbox.stub(),
          error: sandbox.stub(),
        };
        Object.assign(installedExtensions, {short: extension(pkgName), scoped: extension(scopedPkgName)});
        uninstallStub = sandbox.stub(npm, 'uninstallPackage').resolves();
        removeStub = sandbox.stub(config, 'removeExtension').resolves();
        checkUpdateStub = sandbox.stub(ec as any, 'checkForExtensionUpdate').resolves({
          current: '1.0.0',
          safeUpdate: '1.1.0',
          unsafeUpdate: null,
        });
        updateStub = sandbox.stub(ec as any, 'updateExtension').resolves();
        getInstallPathSpy = sandbox.spy(config, 'getInstallPath');
        existsStub = sandbox.stub(fs, 'exists').resolves(true);
        readFileStub = sandbox.stub(fs, 'readFile').resolves('{"appium":{}}');
      });

      afterEach(function () {
        sandbox.restore();
      });

      for (const command of commands) {
        describe(command, function () {
          for (const [input, expectedName] of [
            ['short', 'short'],
            [pkgName, 'short'],
            [scopedPkgName, 'scoped'],
          ]) {
            it(`should accept ${input} as the installed extension`, async function () {
              await assertHandles(command, input, expectedName);
            });
          }

          it('should prefer an extension name over another extension package name', async function () {
            config.installedExtensions[pkgName] = extension('another-package');
            await assertHandles(command, pkgName, pkgName);
          });

          for (const input of ['unknown', pkgName.slice(0, -1), `${pkgName}@1.0.0`, `${scopedPkgName}@1.0.0`]) {
            it(`should reject ${input} without changing the installed-extension error`, async function () {
              const messages: Record<string, string> = {
                uninstall: `Can't uninstall ${type} '${input}'; it is not installed`,
                update: `The ${type} "${input}" was not installed, so can't be updated`,
              };
              const message = messages[command] ?? `The ${type} "${input}" is not installed`;
              await assert.rejects(invoke(command, input), {message});
              sinon.assert.notCalled(uninstallStub);
              sinon.assert.notCalled(removeStub);
              sinon.assert.notCalled(checkUpdateStub);
              sinon.assert.notCalled(updateStub);
              sinon.assert.notCalled(getInstallPathSpy);
            });
          }
        });
      }

      it('should update all extensions for installed even when it matches an extension and a package', async function () {
        config.installedExtensions.short.pkgName = 'installed';
        config.installedExtensions.installed = extension('another-package');

        assert.deepStrictEqual(await invoke('update', 'installed'), {
          updates: {
            short: {from: '1.0.0', to: '1.1.0'},
            scoped: {from: '1.0.0', to: '1.1.0'},
            installed: {from: '1.0.0', to: '1.1.0'},
          },
          errors: {},
        });
        assert.deepStrictEqual(checkUpdateStub.args, [['short'], ['scoped'], ['installed']]);
      });

      it('should preserve the development extension uninstall restriction for a package name', async function () {
        config.installedExtensions.short.installType = 'dev';

        assert.strictEqual(await invoke('uninstall', pkgName), config.installedExtensions);
        sinon.assert.notCalled(uninstallStub);
        sinon.assert.notCalled(removeStub);
      });

      it('should preserve the non-npm extension update restriction for a package name', async function () {
        config.installedExtensions.short.installType = 'local';

        const result = (await invoke('update', pkgName)) as {updates: object; errors: Record<string, Error>};
        assert.deepStrictEqual(result.updates, {});
        assert.deepStrictEqual(Object.keys(result.errors), ['short']);
        sinon.assert.notCalled(checkUpdateStub);
        sinon.assert.notCalled(updateStub);
      });
    });

    describe(`${type} install when the ${type} is already installed`, function () {
      const extName = 'short';
      const pkgName = `appium-test-${type}`;
      const scopedPkgName = `@example/${pkgName}`;
      const otherType = type === 'driver' ? 'plugin' : 'driver';
      const otherExtName = 'other';
      const otherPkgName = `appium-test-${otherType}`;
      let ec: ExtensionCliCommand;
      let tmpRoot: string;
      let installStub: SinonStub;

      function packageJson(name: string, installedAs: string) {
        return {
          name,
          version: '2.0.0',
          appium: {
            [`${type}Name`]: installedAs,
            mainClass: 'TestExtension',
            ...(type === 'driver' ? {automationName: 'Test', platformNames: ['Test']} : {}),
          },
        };
      }

      function install(spec: string, installType: string, packageName?: string): Promise<unknown> {
        return ec.execute({[`${type}Command`]: 'install', [type]: spec, installType, packageName});
      }

      async function createLocalPackage(name: string, installedAs: string): Promise<string> {
        const root = path.join(tmpRoot, 'local');
        await fs.mkdirp(root);
        await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(packageJson(name, installedAs)));
        return root;
      }

      beforeEach(async function () {
        sandbox = sinon.createSandbox();
        tmpRoot = await support.tempDir.openDir();
        const manifest = sandbox.createStubInstance(Manifest);
        sandbox.stub(manifest, 'appiumHome').get(() => tmpRoot);
        manifest.getExtensionData.withArgs(type).returns({
          [extName]: {pkgName, version: '1.0.0', installType: 'npm'},
          scoped: {pkgName: scopedPkgName, version: '1.0.0', installType: 'npm'},
        } as any);
        manifest.getExtensionData.withArgs(otherType).returns({
          [otherExtName]: {pkgName: otherPkgName, version: '1.0.0', installType: 'npm'},
        } as any);
        ec =
          type === 'driver'
            ? new DriverCliCommand({config: DriverConfig.create(manifest), json: true})
            : new PluginCliCommand({config: PluginConfig.create(manifest), json: true});
        // avoids the decorated-message symbol prefix
        (ec as any).log = {
          decorate: (message: string) => message,
          info: sandbox.stub(),
          warn: sandbox.stub(),
        };
        sandbox.stub(npm, 'getPackageInfo').resolves({peerDependencies: {appium: '*'}} as any);
        installStub = sandbox.stub(npm, 'installPackage').resolves({
          pkg: packageJson(pkgName, extName) as any,
          installPath: path.join(tmpRoot, 'node_modules', pkgName),
        });
      });

      afterEach(async function () {
        sandbox.restore();
        await fs.rimraf(tmpRoot);
      });

      for (const [spec, installType, packageName, expectedName] of [
        [pkgName, 'npm', undefined, extName],
        [`${pkgName}@2.0.0`, 'npm', undefined, extName],
        [scopedPkgName, 'npm', undefined, 'scoped'],
        [`${scopedPkgName}@2.0.0`, 'npm', undefined, 'scoped'],
        ['https://example.com/test.git', 'git', pkgName, extName],
        ['example/test', 'github', pkgName, extName],
        // npm would take the package name from the repository, and could replace the installed package
        ['https://example.com/test.git', 'git', extName, extName],
        ['example/test', 'github', extName, extName],
      ] as const) {
        it(`should refuse ${spec} from ${installType}${packageName ? ` with --package=${packageName}` : ''} before running npm`, async function () {
          await assert.rejects(install(spec, installType, packageName), {
            message: new RegExp(`^A ${type} named "${expectedName}" is already installed`),
          });
          sinon.assert.notCalled(installStub);
        });
      }

      it('should refuse a local copy of the installed package before running npm', async function () {
        const root = await createLocalPackage(pkgName, extName);
        await assert.rejects(install(root, 'local'), /named "short" is already installed/);
        sinon.assert.notCalled(installStub);
      });

      it(`should refuse a local package that has the name of the installed ${type} before running npm`, async function () {
        const root = await createLocalPackage('my-fork', extName);
        await assert.rejects(install(root, 'local'), /named "short" is already installed/);
        sinon.assert.notCalled(installStub);
      });

      it('should leave the error to npm if the local package cannot be read', async function () {
        installStub.rejects(new Error('npm failed'));
        await assert.rejects(install(path.join(tmpRoot, 'missing'), 'local'), /npm failed/);
        sinon.assert.calledOnce(installStub);
      });

      for (const spec of [extName, `${extName}@2.0.0`]) {
        it(`should run npm for ${spec} from npm if only the name of an installed ${type} matches the package name`, async function () {
          installStub.rejects(new Error('npm failed'));
          await assert.rejects(install(spec, 'npm'), /npm failed/);
          sinon.assert.calledOnce(installStub);
        });
      }

      it(`should run npm for a local package if only the name of an installed ${type} matches the package name`, async function () {
        installStub.rejects(new Error('npm failed'));
        const root = await createLocalPackage(extName, 'different');
        await assert.rejects(install(root, 'local'), /npm failed/);
        sinon.assert.calledOnce(installStub);
      });

      describe('when a relative local path exists in both the working directory and APPIUM_HOME', function () {
        const originalCwd = process.cwd();
        let workDir: string;

        async function createExample(parent: string, name: string, installedAs: string): Promise<void> {
          const root = path.join(parent, 'example');
          await fs.mkdirp(root);
          await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(packageJson(name, installedAs)));
        }

        beforeEach(async function () {
          workDir = await fs.realpath(await support.tempDir.openDir());
          process.chdir(workDir);
        });

        afterEach(async function () {
          process.chdir(originalCwd);
          await fs.rimraf(workDir);
        });

        it('should pass the path in the working directory to npm', async function () {
          await createExample(workDir, 'another-package', 'different');
          await createExample(tmpRoot, pkgName, extName);
          installStub.rejects(new Error('npm failed'));
          await assert.rejects(install('./example', 'local'), /npm failed/);
          const expectedPath = path.join(workDir, 'example');
          sinon.assert.calledOnceWithExactly(
            installStub,
            tmpRoot,
            expectedPath,
            sinon.match({pkgName: expectedPath, installType: 'local'}),
          );
        });

        it('should check the package in the working directory', async function () {
          await createExample(workDir, pkgName, extName);
          await createExample(tmpRoot, 'another-package', 'different');
          await assert.rejects(install('./example', 'local'), /named "short" is already installed/);
          sinon.assert.notCalled(installStub);
        });
      });

      it(`should refuse a known ${type} if its package is installed under another name before running npm`, async function () {
        (ec as any).knownExtensions = {known: pkgName};
        await assert.rejects(ec.execute({[`${type}Command`]: 'install', [type]: 'known'}), {
          message: new RegExp(`^A ${type} named "${extName}" is already installed`),
        });
        sinon.assert.notCalled(installStub);
      });

      describe(`when the package is installed as a ${otherType}`, function () {
        const expectedError = {message: new RegExp(`^A ${otherType} named "${otherExtName}" is already installed`)};

        for (const [spec, installType, packageName] of [
          [otherPkgName, 'npm', undefined],
          ['https://example.com/test.git', 'git', otherPkgName],
          ['example/test', 'github', otherPkgName],
        ] as const) {
          it(`should refuse it from ${installType} before running npm`, async function () {
            await assert.rejects(install(spec, installType, packageName), expectedError);
            sinon.assert.notCalled(installStub);
          });
        }

        it('should refuse a local copy before running npm', async function () {
          const root = await createLocalPackage(otherPkgName, 'different');
          await assert.rejects(install(root, 'local'), expectedError);
          sinon.assert.notCalled(installStub);
        });

        it(`should refuse a known ${type} before running npm`, async function () {
          (ec as any).knownExtensions = {known: otherPkgName};
          await assert.rejects(ec.execute({[`${type}Command`]: 'install', [type]: 'known'}), expectedError);
          sinon.assert.notCalled(installStub);
        });
      });

      it(`should run npm for a local package if only its ${type} name matches an installed ${otherType}`, async function () {
        installStub.rejects(new Error('npm failed'));
        const root = await createLocalPackage('another-package', otherExtName);
        await assert.rejects(install(root, 'local'), /npm failed/);
        sinon.assert.calledOnce(installStub);
      });

      for (const [spec, installType] of [
        ['https://example.com/test.git', 'git'],
        ['example/test', 'github'],
      ] as const) {
        it(`should run npm for ${installType} if --package only matches the name of an installed ${otherType}`, async function () {
          installStub.rejects(new Error('npm failed'));
          await assert.rejects(install(spec, installType, otherExtName), /npm failed/);
          sinon.assert.calledOnce(installStub);
        });
      }

      it('should refuse a local file before running npm', async function () {
        const tarball = path.join(tmpRoot, 'package.tgz');
        await fs.writeFile(tarball, '');
        await assert.rejects(install(tarball, 'local'), /is not a folder/);
        sinon.assert.notCalled(installStub);
      });

      it('should refuse a local copy of the installed package if its package.json has a BOM', async function () {
        const root = await createLocalPackage(pkgName, extName);
        const pkgJsonPath = path.join(root, 'package.json');
        await fs.writeFile(pkgJsonPath, `\uFEFF${await fs.readFile(pkgJsonPath, 'utf8')}`);
        await assert.rejects(install(root, 'local'), /named "short" is already installed/);
        sinon.assert.notCalled(installStub);
      });

      it('should read the repository URL of an installed package if its package.json has a BOM', async function () {
        const root = await createLocalPackage(pkgName, extName);
        const pkg = {...packageJson(pkgName, extName), repository: 'https://example.com/test'};
        await fs.writeFile(path.join(root, 'package.json'), `\uFEFF${JSON.stringify(pkg)}`);
        assert.strictEqual(
          await (ec as any)._getRepositoryUrl({installed: true, installPath: root}),
          'https://example.com/test',
        );
      });

      it('should run npm for a package that is not installed', async function () {
        installStub.rejects(new Error('npm failed'));
        await assert.rejects(install('another-package', 'npm'), /npm failed/);
        sinon.assert.calledOnce(installStub);
      });
    });

    describe(`${type} _findCompatibleExtVersion()`, function () {
      const COMPATIBLE = '*';
      const TOO_NEW = '^999.0.0'; // requires a newer Appium server version
      const TOO_OLD = '^1.0.0'; // requires an older Appium server version
      const pkgName = `appium-test-${type}`;
      let ec: ExtensionCliCommand;
      let infoStub: SinonStub;

      function findCompatible(pkgVer?: string): Promise<string | undefined> {
        return (ec as any)._findCompatibleExtVersion({
          installSpec: pkgName,
          pkgName,
          pkgVer,
          installType: 'npm',
        });
      }

      // Creates a stub for the `npm info` command,
      // handling packages with or without version suffixes, plus the `versions` argument
      function stubRegistry(reqs: Record<string, string>): void {
        const versions = Object.keys(reqs);
        const latest = semver.maxSatisfying(versions, '*');
        infoStub.callsFake(async (spec: string, entries: string[]) => {
          if (entries.includes('versions')) {
            return versions;
          }
          const ver = spec === pkgName ? latest : spec.slice(pkgName.length + 1);
          return {peerDependencies: {appium: reqs[ver as string]}};
        });
      }

      // Keeps track of the checked package versions
      function queriedVersions(): string[] {
        return infoStub.args.filter(([, entries]) => !entries.includes('versions')).map(([spec]) => spec);
      }

      beforeEach(function () {
        sandbox = sinon.createSandbox();
        const manifest = sandbox.createStubInstance(Manifest);
        if (type === 'driver') {
          ec = new DriverCliCommand({config: DriverConfig.create(manifest), json: true});
        } else {
          ec = new PluginCliCommand({config: PluginConfig.create(manifest), json: true});
        }
        // avoids the decorated-message symbol prefix
        (ec as any).log = {
          decorate: (message: string) => message,
          info: sandbox.stub(),
          warn: sandbox.stub(),
        };
        infoStub = sandbox.stub(npm, 'getPackageInfo');
      });

      afterEach(function () {
        sandbox.restore();
      });

      it('should not look for other versions if the latest one is compatible', async function () {
        stubRegistry({'1.0.0': TOO_OLD, '2.0.0': COMPATIBLE});
        assert.strictEqual(await findCompatible(), undefined);
        assert.deepStrictEqual(queriedVersions(), [pkgName]);
      });

      it('should pass if a specific compatible version was requested', async function () {
        stubRegistry({'1.0.0': TOO_OLD, '2.0.0': COMPATIBLE, '3.0.0': TOO_NEW});
        assert.strictEqual(await findCompatible('2.0.0'), undefined);
        assert.deepStrictEqual(queriedVersions(), [`${pkgName}@2.0.0`]);
      });

      it('should throw if a specific incompatible version was requested', async function () {
        stubRegistry({'1.0.0': TOO_OLD, '2.0.0': COMPATIBLE, '3.0.0': TOO_NEW});
        await assert.rejects(findCompatible('3.0.0'), /cannot be installed because the server version it requires/);
        await assert.rejects(findCompatible('1.0.0'), /cannot be installed because the server version it requires/);
        sinon.assert.neverCalledWith(infoStub, pkgName, ['versions']);
      });

      it('should fall back to the latest version of the newest compatible major', async function () {
        stubRegistry({
          '1.5.0': TOO_OLD,
          '2.9.0': COMPATIBLE,
          '2.10.0': COMPATIBLE,
          '3.0.0': TOO_NEW,
          '4.0.0': TOO_NEW,
        });
        assert.strictEqual(await findCompatible(), '2.10.0');
        // 1.5.0 is the oldest, so it is checked first; it is incompatible, but newer versions may still match
        assert.deepStrictEqual(queriedVersions(), [
          pkgName,
          `${pkgName}@1.5.0`,
          `${pkgName}@3.0.0`,
          `${pkgName}@2.10.0`,
        ]);
      });

      it('should fall back to the oldest major if only it is compatible', async function () {
        stubRegistry({'1.0.0': COMPATIBLE, '2.0.0': TOO_NEW, '3.0.0': TOO_NEW});
        assert.strictEqual(await findCompatible(), '1.0.0');
        assert.deepStrictEqual(queriedVersions(), [pkgName, `${pkgName}@1.0.0`, `${pkgName}@2.0.0`]);
      });

      it('should fail fast if even the oldest version requires a newer server', async function () {
        stubRegistry({'1.0.0': TOO_NEW, '2.0.0': TOO_NEW, '3.0.0': TOO_NEW});
        await assert.rejects(findCompatible(), /none of its versions are compatible/);
        assert.deepStrictEqual(queriedVersions(), [pkgName, `${pkgName}@1.0.0`]);
      });

      it('should fail fast if even the newest version requires an older server', async function () {
        stubRegistry({'1.0.0': TOO_OLD, '2.0.0': TOO_OLD, '3.0.0': TOO_OLD});
        await assert.rejects(findCompatible(), /cannot be installed because the server version it requires/);
        assert.deepStrictEqual(queriedVersions(), [pkgName]);
      });

      it('should throw if no version is compatible', async function () {
        stubRegistry({'1.0.0': TOO_OLD, '2.0.0': TOO_NEW, '3.0.0': TOO_NEW});
        await assert.rejects(findCompatible(), /none of its versions are compatible/);
        assert.deepStrictEqual(queriedVersions(), [pkgName, `${pkgName}@1.0.0`, `${pkgName}@2.0.0`]);
      });

      it('should throw if the latest is the only version and it is incompatible', async function () {
        stubRegistry({'1.0.0': TOO_NEW});
        await assert.rejects(findCompatible(), /none of its versions are compatible/);
      });
    });

    describe(`${type} _warnIfServerIncompatible()`, function () {
      const pkgName = `appium-test-${type}`;
      let ec: ExtensionCliCommand;
      let warnStub: SinonStub;

      beforeEach(function () {
        sandbox = sinon.createSandbox();
        const manifest = sandbox.createStubInstance(Manifest);
        warnStub = sandbox.stub();
        const config = type === 'driver' ? DriverConfig.create(manifest) : PluginConfig.create(manifest);
        ec =
          type === 'driver'
            ? new DriverCliCommand({config: config as any, json: true})
            : new PluginCliCommand({config: config as any, json: true});
        (ec as any).log = {decorate: (message: string) => message, info: sandbox.stub(), warn: warnStub};
      });

      afterEach(function () {
        sandbox.restore();
      });

      const warn = (pkg: object) => (ec as any)._warnIfServerIncompatible('/some/path', {name: pkgName, ...pkg});

      it('should warn with the minimum server version if the peer range is not satisfied', function () {
        warn({peerDependencies: {appium: '^999.1.0'}});
        sinon.assert.calledOnce(warnStub);
        assert.match(warnStub.args[0][0], /requires the Appium server \^999\.1\.0/);
        assert.match(warnStub.args[0][0], /at least 999\.1\.0/);
      });

      it('should not suggest a server upgrade if the server is newer than the supported range', function () {
        warn({peerDependencies: {appium: '^1.0.0'}});
        sinon.assert.calledOnce(warnStub);
        assert.match(
          warnStub.args[0][0],
          /Use a server version matching \^1\.0\.0 or wait for an extension release that supports /,
        );
        assert.doesNotMatch(warnStub.args[0][0], /Upgrade the server/);
      });

      it('should give a neutral advice if the server falls into a gap of the supported range', function () {
        warn({peerDependencies: {appium: '^1.0.0 || ^999.0.0'}});
        sinon.assert.calledOnce(warnStub);
        assert.match(warnStub.args[0][0], /Use a server version matching \^1\.0\.0 \|\| \^999\.0\.0\.$/);
        assert.doesNotMatch(warnStub.args[0][0], /Upgrade the server|wait for an extension release/);
      });

      it('should also consider the regular dependency', function () {
        warn({dependencies: {appium: '^999.0.0'}});
        sinon.assert.calledOnce(warnStub);
      });

      it('should not warn if the range is satisfied or not declared', function () {
        warn({peerDependencies: {appium: '*'}});
        warn({});
        sinon.assert.notCalled(warnStub);
      });

      it('should not warn if the declared value is not a semver range', function () {
        warn({peerDependencies: {appium: 'github:appium/appium'}});
        sinon.assert.notCalled(warnStub);
      });
    });
  }

  describe('injectAppiumSymlinks', function () {
    let fsExistsStub: SinonStub;
    let fsSymlinkStub: SinonStub;
    let isWindowsStub: SinonStub;
    let logger: AppiumLogger;
    let injectAppiumSymlinks: typeof injectAppiumSymlinksStatic;
    let importCounter = 0;

    // `system` (unlike `fs`) is an ES module namespace object on `@appium/support`'s public
    // surface (frozen), so sinon can't stub `system.isWindows` directly. Mock `@appium/support`
    // with a plain, stubbable replacement for `system` instead. `extension-command.js` is
    // already statically imported at the top of this file (before this mock exists), so it
    // must be re-imported with a cache-busting query to pick up the mock.
    before(function () {
      isWindowsStub = sinon.stub();
      // `default` is destructured out: on Node 22, passing a `default` key through
      // `namedExports` makes `mock.module()` generate invalid synthetic module source.
      const {default: _unusedDefault, ...supportWithoutDefault} = support;
      mock.module('@appium/support', {
        namedExports: {...supportWithoutDefault, system: {...support.system, isWindows: isWindowsStub}},
      });
    });

    after(function () {
      mock.reset();
    });

    beforeEach(async function () {
      sandbox = sinon.createSandbox();
      fsExistsStub = sandbox.stub(fs, 'exists');
      fsSymlinkStub = sandbox.stub(fs, 'symlink');
      isWindowsStub.reset();
      isWindowsStub.returns(false);
      logger = {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
        debug: sandbox.stub(),
      } as unknown as AppiumLogger;

      const mod = await import(`../../../lib/cli/extension-command.js?t=${importCounter++}`);
      ({injectAppiumSymlinks} = mod);
    });

    afterEach(function () {
      sandbox.verify();
      sandbox.restore();
    });

    describe('when there are no installed extensions', function () {
      it('should not create any symlinks', async function () {
        const driverConfig = {installedExtensions: {}};
        const pluginConfig = {installedExtensions: {}};

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });
    });

    describe('when there are npm-installed drivers', function () {
      it('should create symlinks for npm-installed drivers', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules').resolves(true);
        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules/appium').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.ok(fsExistsStub.calledWith('/path/to/driver-for-test/node_modules'));
        assert.ok(fsExistsStub.calledWith('/path/to/driver-for-test/node_modules/appium'));
        assert.strictEqual(fsSymlinkStub.calledOnce, true);
        assert.ok(fsSymlinkStub.calledWith(appiumPackageRoot, '/path/to/driver-for-test/node_modules/appium', 'dir'));
      });

      it('should create junction symlinks on Windows', async function () {
        isWindowsStub.returns(true);
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules').resolves(true);
        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules/appium').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.ok(
          fsSymlinkStub.calledWith(appiumPackageRoot, '/path/to/driver-for-test/node_modules/appium', 'junction'),
        );
      });

      it('should not create symlinks if node_modules directory does not exist', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });

      it('should not create symlinks if symlink already exists', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.resolves(true);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });
    });

    describe('when there are npm-installed plugins', function () {
      it('should create symlinks for npm-installed plugins', async function () {
        const driverConfig = {installedExtensions: {}};
        const pluginConfig = {
          installedExtensions: {
            'plugin-for-test': {
              installType: 'npm',
              installPath: '/path/to/plugin-for-test',
            },
          },
        };

        fsExistsStub.withArgs('/path/to/plugin-for-test/node_modules').resolves(true);
        fsExistsStub.withArgs('/path/to/plugin-for-test/node_modules/appium').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.calledOnce, true);
        assert.ok(fsSymlinkStub.calledWith(appiumPackageRoot, '/path/to/plugin-for-test/node_modules/appium', 'dir'));
      });
    });

    describe('when there are both drivers and plugins', function () {
      it('should create symlinks for all npm-installed extensions', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {
          installedExtensions: {
            'plugin-for-test': {
              installType: 'npm',
              installPath: '/path/to/plugin-for-test',
            },
          },
        };

        fsExistsStub.resolves(true);
        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules/appium').resolves(false);
        fsExistsStub.withArgs('/path/to/plugin-for-test/node_modules/appium').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.calledTwice, true);
      });

      it('should not create symlinks for invalid format - no installPath', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
            },
          },
        };
        const pluginConfig = {
          installedExtensions: {
            'plugin-for-test': {
              installType: 'npm',
            },
          },
        };

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });
    });

    describe('when there are non-npm installed extensions', function () {
      for (const installType of ['git', 'local', 'github']) {
        it(`should skip ${installType}-installed extensions`, async function () {
          const driverConfig = {
            installedExtensions: {
              [`${installType}-driver`]: {
                installType,
                installPath: `/path/to/${installType}-driver`,
              },
            },
          };
          const pluginConfig = {installedExtensions: {}};

          await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

          assert.strictEqual(fsSymlinkStub.called, false);
        });
      }

      it('should only create symlinks for npm-installed extensions when mixed', async function () {
        const driverConfig = {
          installedExtensions: {
            'npm-driver': {
              installType: 'npm',
              installPath: '/path/to/npm-driver',
            },
            'git-driver': {
              installType: 'git',
              installPath: '/path/to/git-driver',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.resolves(true);
        fsExistsStub.withArgs('/path/to/npm-driver/node_modules/appium').resolves(false);

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.calledOnce, true);
        assert.ok(fsSymlinkStub.calledWith(appiumPackageRoot, '/path/to/npm-driver/node_modules/appium', 'dir'));
      });
    });

    describe('error handling', function () {
      it('should log info message when symlink creation fails', async function () {
        const driverConfig = {
          installedExtensions: {
            'driver-for-test': {
              installType: 'npm',
              installPath: '/path/to/driver-for-test',
            },
          },
        };
        const pluginConfig = {installedExtensions: {}};

        fsExistsStub.resolves(true);
        fsExistsStub.withArgs('/path/to/driver-for-test/node_modules/appium').resolves(false);
        fsSymlinkStub.rejects(new Error('Permission denied'));

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual((logger.info as unknown as SinonStub).calledOnce, true);
        // @ts-ignore
        assert.match(logger.info.args[0][0], /Cannot create a symlink/);
        // @ts-ignore
        assert.match(logger.info.args[0][0], /Permission denied/);
      });
    });

    describe('with null or undefined configs', function () {
      it('should handle null installedExtensions', async function () {
        const driverConfig = {installedExtensions: null};
        const pluginConfig = {installedExtensions: null};

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });

      it('should handle undefined installedExtensions', async function () {
        const driverConfig = {};
        const pluginConfig = {};

        await injectAppiumSymlinks(asExtensionConfig(driverConfig), asExtensionConfig(pluginConfig), logger);

        assert.strictEqual(fsSymlinkStub.called, false);
      });
    });
  });
});
