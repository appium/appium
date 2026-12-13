import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it} from 'node:test';
import type {TestContext} from 'node:test';

import {fs, system, tempDir} from '@appium/support';

import {INSTALL_LOCKFILE_RELATIVE_PATH} from '../../../lib/constants.js';
import {log} from '../../../lib/logger.js';
import {NPM, resolveFrom} from '../../../lib/utils/npm.js';

interface Lookup {
  version: string;
  allowScripts?: unknown;
}

describe('utils/npm', function () {
  it('explains when npm.cmd cannot be found and preserves the cause', {skip: !system.isWindows()}, async function (t) {
    const cause = new Error('not found: npm.cmd');
    t.mock.method(fs, 'which', async () => {
      throw cause;
    });
    await assert.rejects(new NPM().exec('version', [], {cwd: process.cwd()}), (error: Error) => {
      assert.match(error.message, /Cannot find npm\.cmd on PATH/);
      assert.equal(error.cause, cause);
      return true;
    });
  });

  describe('installPackage()', function () {
    for (const hasAppiumDependency of [false, true]) {
      it(`installs a local source directly with live links (has Appium dependency: ${hasAppiumDependency})`, async function (t) {
        const {cwd, pkgName, pkg, installPath} = await createInstalledPackage(t);
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async () => ({stdout: '', stderr: '', code: 0}));
        const source = path.join(cwd, 'source');

        const receipt = await npm.installPackage(cwd, source, {
          pkgName,
          installType: 'local',
          hasAppiumDependency,
        });

        assert.strictEqual(exec.mock.callCount(), 1);
        const [command, args, options] = exec.mock.calls[0].arguments;
        assert.strictEqual(command, 'install');
        assert.ok(args);
        assert.ok(options);
        assert.strictEqual(args.filter((arg) => arg === '--install-links=false').length, 1);
        assert.strictEqual(args.at(-1), source);
        assert.ok(args.includes('--save-dev'));
        assert.ok(args.includes('--no-audit'));
        assert.strictEqual(args.includes('--save-exact'), !hasAppiumDependency);
        assert.strictEqual(args.includes('--no-package-lock'), !hasAppiumDependency);
        assert.strictEqual(options.cwd, cwd);
        assert.strictEqual(options.json, true);
        assert.deepStrictEqual(receipt, {installPath, pkg});
      });
    }

    for (const installType of ['npm', 'git', undefined]) {
      it(`does not override link configuration for ${installType ?? 'default'} installs`, async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async () => ({stdout: '', stderr: '', code: 0}));
        const spec = installType === 'git' ? 'https://example.com/fixture.git' : `${pkgName}@1.0.0`;

        await npm.installPackage(cwd, spec, {pkgName, installType, hasAppiumDependency: true});

        // registry installs also look up the install script policy declared by the package
        const installCall = exec.mock.calls.find((call) => call.arguments[0] === 'install');
        assert.strictEqual(exec.mock.callCount(), installType === 'npm' ? 2 : 1);
        assert.deepStrictEqual(installCall?.arguments[1], ['--save-dev', '--no-progress', '--no-audit', spec]);
      });
    }

    it('holds the install lock while it modifies the package.json of the Appium home', async function (t) {
      const {cwd, pkgName} = await createInstalledPackage(t);
      const lockFile = path.join(cwd, INSTALL_LOCKFILE_RELATIVE_PATH);
      const npm = new NPM();
      const locked: Record<string, boolean> = {};
      t.mock.method(npm, 'exec', async (command: string) => {
        if (command === 'install') {
          locked.atInstall = await fs.exists(lockFile);
          locked.policyAtInstall = Boolean(
            JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8')).allowScripts,
          );
        }
        const json = command === 'pack' ? [{name: pkgName, version: '1.0.0'}] : {native: true};
        return {stdout: '', stderr: '', code: 0, ...(command === 'install' ? {} : {json})};
      });

      await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

      assert.deepStrictEqual(locked, {atInstall: true, policyAtInstall: true});
      assert.strictEqual(await fs.exists(lockFile), false);
      assert.strictEqual(JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8')).allowScripts, undefined);
    });

    describe('declared install script policy', function () {
      // Mocks the lookups (`pack` resolves the version, `view` reads its policy) and records the
      // package.json of the Appium home as `npm install` sees it
      const mockLookup = (command: string, {version, allowScripts}: Lookup) =>
        command === 'pack' ? {json: [{name: 'pkg', version}]} : command === 'view' ? {json: allowScripts} : {};
      const stubExec = (npm: NPM, t: TestContext, cwd: string, lookup: Lookup) => {
        const seen: {atInstall?: any} = {};
        const exec = t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            seen.atInstall = JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'));
          }
          return {stdout: '', stderr: '', code: 0, ...mockLookup(command, lookup)};
        });
        return {exec, seen};
      };
      const writePkg = async (dir: string, json: object) => {
        await fs.mkdirp(dir);
        await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(json));
      };
      const readHome = async (cwd: string) => JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'));

      it('applies the policy declared by a registry package only while it is being installed', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({devDependencies: {other: '1.0.0'}}));
        const npm = new NPM();
        const {exec, seen} = stubExec(npm, t, cwd, {
          version: '1.0.0',
          allowScripts: {native: true, 'downloader@2.0.0': false},
        });

        await npm.installPackage(cwd, `${pkgName}@1.0.0`, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.deepStrictEqual(exec.mock.calls[0].arguments.slice(0, 2), ['pack', [`${pkgName}@1.0.0`, '--dry-run']]);
        // the policy is read for the exact version, so other versions cannot affect the output
        assert.deepStrictEqual(exec.mock.calls[1].arguments.slice(0, 2), [
          'view',
          [`${pkgName}@1.0.0`, 'allowScripts'],
        ]);
        assert.strictEqual(exec.mock.calls[2].arguments[0], 'install');
        assert.deepStrictEqual(exec.mock.calls[2].arguments[1]?.at(-1), `${pkgName}@1.0.0`);
        // the policy is in place while npm installs the package...
        assert.deepStrictEqual(seen.atInstall, {
          devDependencies: {other: '1.0.0'},
          allowScripts: {native: true, 'downloader@2.0.0': false},
        });
        // ...and does not leak into the installation of other extensions
        assert.deepStrictEqual(await readHome(cwd), {devDependencies: {other: '1.0.0'}});
      });

      it('creates the package.json of the Appium home if needed', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.deepStrictEqual(seen.atInstall, {allowScripts: {native: true}});
        assert.deepStrictEqual(await readHome(cwd), {});
      });

      it('never overrides the decision of the user, and keeps it afterwards', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({allowScripts: {native: false, mine: true}}));
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true, other: true}});

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.deepStrictEqual(seen.atInstall.allowScripts, {native: false, mine: true, other: true});
        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {native: false, mine: true});
      });

      it('does not let an entry of the extension override a decision of the user for the same package', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({allowScripts: {addon: true}}));
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {
          version: '1.0.0',
          allowScripts: {'addon@1.0.0': false, '@scope/other@2.0.0': true, other: false},
        });

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.deepStrictEqual(seen.atInstall.allowScripts, {
          addon: true,
          '@scope/other@2.0.0': true,
          other: false,
        });
        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {addon: true});
      });

      it('installs the version npm has picked, with the policy of that very version', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        const {exec, seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});

        await npm.installPackage(cwd, `${pkgName}@^1`, {pkgName, installType: 'npm', hasAppiumDependency: false});

        // npm may pick an older release than the newest one (e.g. due to the `before` setting)
        assert.deepStrictEqual(seen.atInstall.allowScripts, {native: true});
        assert.strictEqual(exec.mock.calls.at(-1)?.arguments[1]?.at(-1), `${pkgName}@1.0.0`);
      });

      it('reports a policy that could not be removed', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        const warn = t.mock.method(log, 'warn', () => {});
        const writeFile = fs.writeFile.bind(fs);
        let installed = false;
        t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
          if (installed) {
            throw new Error('disk is full');
          }
          return await writeFile(...args);
        });
        t.mock.method(npm, 'exec', async (command: string) => {
          installed ||= command === 'install';
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.strictEqual(warn.mock.callCount(), 1);
        const message = String(warn.mock.calls[0].arguments[0]);
        assert.ok(message.includes(path.join(cwd, 'package.json')));
        assert.ok(message.includes('disk is full'));
        assert.ok(message.includes('native'));
      });

      it('keeps what npm has changed in the package.json meanwhile', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            const home = await readHome(cwd);
            home.devDependencies = {[pkgName]: '1.0.0'};
            await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify(home));
          }
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.deepStrictEqual(await readHome(cwd), {devDependencies: {[pkgName]: '1.0.0'}});
      });

      it('removes the policy also if the installation fails', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            throw new Error('install failed');
          }
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await assert.rejects(
          npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false}),
          /install failed/,
        );
        assert.deepStrictEqual(await readHome(cwd), {});
      });

      it('keeps the policies of the installed extensions in force for the next installation', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(
          path.join(cwd, 'package.json'),
          JSON.stringify({
            devDependencies: {driverA: '1.0.0', gone: '1.0.0'},
            allowScripts: {mine: true, native: false},
          }),
        );
        await writePkg(path.join(cwd, 'node_modules', 'driverA'), {
          name: 'driverA',
          dependencies: {mid: '1.0.0', native: '1.0.0', old: '2.0.0', absent: '1.0.0'},
          allowScripts: {native: true, addon: true, 'old@<1': true, absent: true, bad: 'yes'},
        });
        // dependencies of driverA: nested, hoisted and deeply nested ones
        const modulesA = path.join(cwd, 'node_modules', 'driverA', 'node_modules');
        await writePkg(path.join(modulesA, 'mid'), {name: 'mid', version: '1.0.0', dependencies: {addon: '*'}});
        await writePkg(path.join(modulesA, 'mid', 'node_modules', 'addon'), {name: 'addon', version: '2.1.0'});
        await writePkg(path.join(modulesA, 'native'), {name: 'native', version: '1.0.0'});
        await writePkg(path.join(cwd, 'node_modules', 'old'), {name: 'old', version: '2.0.0'});
        // belongs to someone else
        await writePkg(path.join(cwd, 'node_modules', 'addon'), {name: 'addon', version: '3.0.0'});
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {other: true}});

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        // pinned to the versions installed for driverA, so `addon@3.0.0` stays unapproved;
        // `native` is decided by the user, `old` is out of the range, `absent` is not installed
        assert.deepStrictEqual(seen.atInstall.allowScripts, {
          mine: true,
          native: false,
          'addon@2.1.0': true,
          other: true,
        });
        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {mine: true, native: false});
      });

      it('does not touch the package.json if the package declares nothing new', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const original = JSON.stringify({allowScripts: {native: true}});
        await fs.writeFile(path.join(cwd, 'package.json'), original);
        const npm = new NPM();
        stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});

        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

        assert.strictEqual(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'), original);
      });

      it('still installs if the policy cannot be looked up', async function (t) {
        const {cwd, pkgName, pkg, installPath} = await createInstalledPackage(t);
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'pack') {
            throw new Error('offline');
          }
          return {stdout: '', stderr: '', code: 0};
        });

        const receipt = await npm.installPackage(cwd, pkgName, {
          pkgName,
          installType: 'npm',
          hasAppiumDependency: false,
        });

        assert.deepStrictEqual(receipt, {installPath, pkg});
        assert.strictEqual(exec.mock.calls.at(-1)?.arguments[0], 'install');
      });

      for (const installType of ['git', 'local', 'github', undefined]) {
        it(`does not look up the policy for ${installType ?? 'default'} installs`, async function (t) {
          const {cwd, pkgName} = await createInstalledPackage(t);
          const npm = new NPM();
          const {exec} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});

          await npm.installPackage(cwd, 'some-spec', {pkgName, installType, hasAppiumDependency: true});

          assert.deepStrictEqual(
            exec.mock.calls.map((call) => call.arguments[0]),
            ['install'],
          );
        });
      }
    });
  });

  describe('resolveRegistryPackage()', function () {
    const mockNpm = (t: TestContext, handlers: Record<string, unknown>) => {
      const npm = new NPM();
      const exec = t.mock.method(npm, 'exec', async (command: string) => {
        const handler = handlers[command];
        if (handler instanceof Error) {
          throw handler;
        }
        return {stdout: '', stderr: '', code: 0, json: handler};
      });
      return {npm, exec};
    };

    it('returns the version picked by npm and the policy of that version', async function (t) {
      const {npm, exec} = mockNpm(t, {
        pack: [{name: 'pkg', version: '1.2.0'}],
        view: {a: true, b: false},
      });
      assert.deepStrictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg@^1', 'pkg'), {
        version: '1.2.0',
        allowScripts: {a: true, b: false},
      });
      assert.deepStrictEqual(
        exec.mock.calls.map((call) => call.arguments.slice(0, 2)),
        [
          ['pack', ['pkg@^1', '--dry-run']],
          ['view', ['pkg@1.2.0', 'allowScripts']],
        ],
      );
    });

    it('returns an empty policy if the package declares none', async function (t) {
      // npm prints nothing if the field is missing
      const {npm} = mockNpm(t, {pack: [{name: 'pkg', version: '1.2.0'}], view: undefined});
      assert.deepStrictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg'), {
        version: '1.2.0',
        allowScripts: {},
      });
    });

    it('returns null if npm does not print a version', async function (t) {
      for (const pack of [undefined, [], [{name: 'pkg'}], [{name: 'pkg', version: 'bad'}]]) {
        const {npm} = mockNpm(t, {pack, view: {a: true}});
        assert.strictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg'), null);
      }
    });

    it('ignores malformed policies and entries', async function (t) {
      const resolve = async (view: unknown) =>
        (
          await mockNpm(t, {pack: [{name: 'pkg', version: '1.0.0'}], view}).npm.resolveRegistryPackage(
            '/some/cwd',
            'pkg',
            'pkg',
          )
        )?.allowScripts;
      assert.deepStrictEqual(await resolve(['a']), {});
      assert.deepStrictEqual(await resolve('yes'), {});
      assert.deepStrictEqual(await resolve({ok: true, bad: 'yes', also: 1, '': true}), {ok: true});
    });

    it('returns null if npm fails', async function (t) {
      for (const failing of ['pack', 'view']) {
        const {npm} = mockNpm(t, {
          pack: [{name: 'missing', version: '1.0.0'}],
          view: {a: true},
          [failing]: new Error('E404'),
        });
        assert.strictEqual(await npm.resolveRegistryPackage('/some/cwd', 'missing', 'missing'), null);
      }
    });
  });

  describe('resolveFrom()', function () {
    const appiumRoot = path.join(import.meta.dirname, '..', '..', '..');

    it('should resolve a package path from a directory', async function () {
      const resolved = await resolveFrom(appiumRoot, 'semver/package.json');
      assert.match(resolved, /semver[/\\]package\.json$/);
    });

    it('should reject when the module cannot be resolved', async function () {
      await assert.rejects(resolveFrom(appiumRoot, 'nonexistent-appium-package-xyz/package.json'));
    });
  });

  describe('uninstallPackage()', function () {
    it('should disable audit while holding the install lock', async function (t) {
      const {cwd} = await createInstalledPackage(t);
      const lockFile = path.join(cwd, INSTALL_LOCKFILE_RELATIVE_PATH);
      const npm = new NPM();
      let lockedDuringUninstall: boolean | undefined;
      const exec = t.mock.method(npm, 'exec', async () => {
        lockedDuringUninstall = await fs.exists(lockFile);
        return {stdout: '', stderr: '', code: 0};
      });

      await npm.uninstallPackage(cwd, '@appium/fake-driver');

      assert.strictEqual(exec.mock.callCount(), 1);
      const [command, args, options] = exec.mock.calls[0].arguments;
      assert.strictEqual(command, 'uninstall');
      assert.deepStrictEqual(args, ['@appium/fake-driver', '--no-audit']);
      assert.ok(options);
      assert.strictEqual(options.cwd, cwd);
      assert.strictEqual(lockedDuringUninstall, true);
      assert.strictEqual(await fs.exists(lockFile), false);
    });
  });

  describe('getLatestSafeUpgradeFromVersions()', function () {
    const versions1 = [
      '0.1.0',
      '0.1.1',
      '0.2.0',
      '0.2.5',
      '1.0.0',
      '1.0.1',
      '1.1.5',
      '1.2.7',
      '2.0.0',
      '1.2.8-beta',
      '1.2.9-alpha',
      '1.3.0-rc',
      '2.0.1-beta',
    ];
    const npm = new NPM();
    it('should get the latest minor upgrade in a list of versions', function () {
      assert.strictEqual(npm.getLatestSafeUpgradeFromVersions('0.1.0', versions1), '0.2.5');
      assert.strictEqual(npm.getLatestSafeUpgradeFromVersions('1.0.0', versions1), '1.2.7');
      assert.strictEqual(npm.getLatestSafeUpgradeFromVersions('0.2.0', versions1), '0.2.5');
    });
    it('should throw if the current version cannot be parsed', function () {
      assert.throws(() => {
        npm.getLatestSafeUpgradeFromVersions('', versions1);
      });
    });
    it('should ignore an error if one of versions cannot be parsed', function () {
      assert.strictEqual(npm.getLatestSafeUpgradeFromVersions('0.1.0', ['', '0.2.0']), '0.2.0');
    });
    it('should return null if no newer version is found', function () {
      assert.strictEqual(npm.getLatestSafeUpgradeFromVersions('10', versions1), null);
    });
  });
});

async function createInstalledPackage(t: TestContext) {
  const cwd = await fs.realpath(await tempDir.openDir());
  t.after(async () => {
    await fs.rimraf(cwd);
  });
  const pkgName = 'fixture-local-extension';
  const pkg = {name: pkgName, version: '1.0.0'};
  const installPath = path.join(cwd, 'node_modules', pkgName);
  await fs.mkdir(installPath, {recursive: true});
  await fs.writeFile(path.join(installPath, 'package.json'), JSON.stringify(pkg));
  return {cwd, pkgName, pkg, installPath};
}
