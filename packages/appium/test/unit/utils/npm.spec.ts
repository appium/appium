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

    it('reads the package.json of the installed package if it has a BOM', async function (t) {
      const {cwd, pkgName, pkg, installPath} = await createInstalledPackage(t);
      await fs.writeFile(path.join(installPath, 'package.json'), `\uFEFF${JSON.stringify(pkg)}`);
      const npm = new NPM();
      t.mock.method(npm, 'exec', async () => ({stdout: '', stderr: '', code: 0}));

      const receipt = await npm.installPackage(cwd, installPath, {
        pkgName,
        installType: 'local',
        hasAppiumDependency: true,
      });

      assert.deepStrictEqual(receipt, {installPath, pkg});
    });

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
        const json = command === 'pack' ? [{name: pkgName, version: '1.0.0'}] : {allowScripts: {native: true}};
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
      const mockLookup = (command: string, {version, allowScripts}: Lookup) => {
        if (command === 'pack') {
          return {json: [{name: 'pkg', version}]};
        }
        return command === 'view' ? {json: {allowScripts}} : {};
      };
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
        assert.deepStrictEqual(exec.mock.calls[1].arguments.slice(0, 2), ['view', [`${pkgName}@1.0.0`]]);
        assert.deepStrictEqual(exec.mock.calls[2].arguments.slice(0, 2), ['config', ['get', 'allow-scripts']]);
        assert.strictEqual(exec.mock.calls[3].arguments[0], 'install');
        assert.deepStrictEqual(exec.mock.calls[3].arguments[1]?.at(-1), `${pkgName}@1.0.0`);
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

      // Installs `driverA` (declaring `policy`) with the given nested dependencies into the home
      const installDriverA = async (
        cwd: string,
        policy: Record<string, unknown>,
        nested: Record<string, string> = {},
        home: object = {},
        {spec = '1.0.0', metadata = {driverName: 'a'}}: {spec?: string; metadata?: object | null} = {},
      ) => {
        await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({devDependencies: {driverA: spec}, ...home}));
        const dir = path.join(cwd, 'node_modules', 'driverA');
        await writePkg(dir, {
          name: 'driverA',
          dependencies: nested,
          allowScripts: policy,
          ...(metadata ? {appium: metadata} : {}),
        });
        for (const [name, version] of Object.entries(nested)) {
          await writePkg(path.join(dir, 'node_modules', name), {name, version});
        }
      };
      const install = async (npm: NPM, cwd: string, pkgName: string) =>
        await npm.installPackage(cwd, pkgName, {pkgName, installType: 'npm', hasAppiumDependency: false});

      it('keeps the policies of the installed extensions in force for the next installation', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await installDriverA(
          cwd,
          {native: true, addon: true, 'old@<1': true, absent: true, bad: 'yes'},
          {native: '1.0.0', old: '2.0.0'},
          {allowScripts: {mine: true, native: false}},
        );
        // deeply nested and hoisted dependencies of driverA
        const modulesA = path.join(cwd, 'node_modules', 'driverA', 'node_modules');
        await writePkg(path.join(modulesA, 'old'), {name: 'old', version: '2.0.0', dependencies: {addon: '*'}});
        await writePkg(path.join(modulesA, 'old', 'node_modules', 'addon'), {name: 'addon', version: '2.1.0'});
        // belongs to someone else
        await writePkg(path.join(cwd, 'node_modules', 'addon'), {name: 'addon', version: '3.0.0'});
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {other: true}});

        await install(npm, cwd, pkgName);

        // narrowed to the versions installed for driverA, so `addon@3.0.0` stays unapproved;
        // `native` is decided by the user, `old` is out of the range, `absent` is not installed
        assert.deepStrictEqual(seen.atInstall.allowScripts, {
          mine: true,
          native: false,
          'addon@2.1.0': true,
          other: true,
        });
        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {mine: true, native: false});
      });

      it('keeps the policy of an installed extension if the package.json files have a BOM', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await installDriverA(cwd, {native: false, addon: true}, {native: '1.0.0', addon: '2.0.0'}, {});
        const driverDir = path.join(cwd, 'node_modules', 'driverA');
        const manifests = await fs.glob('**/package.json', {cwd: driverDir, absolute: true});
        // driverA and both of its dependencies
        assert.strictEqual(manifests.length, 3);
        for (const manifest of manifests) {
          await fs.writeFile(manifest, `\uFEFF${await fs.readFile(manifest, 'utf8')}`);
        }
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {other: true}});

        await install(npm, cwd, pkgName);

        assert.deepStrictEqual(seen.atInstall.allowScripts, {
          'native@1.0.0': false,
          'addon@2.0.0': true,
          other: true,
        });
      });

      it('restores the policies only of the registry-installed extensions', async function (t) {
        for (const options of [
          {spec: 'file:../driverA'},
          {spec: 'git+https://github.com/org/driverA.git'},
          {metadata: null}, // an ordinary dependency
        ]) {
          const {cwd, pkgName} = await createInstalledPackage(t);
          await installDriverA(cwd, {addon: true}, {addon: '1.0.0'}, {}, options);
          const npm = new NPM();
          const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {other: true}});

          await install(npm, cwd, pkgName);

          assert.deepStrictEqual(seen.atInstall.allowScripts, {other: true}, JSON.stringify(options));
        }
      });

      it('lets a later install see the approvals of an install that overlaps with it', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(path.join(cwd, 'package.json'), '{}');
        const npm = new NPM();
        const seenByB: any[] = [];
        let aHasTheLock!: () => void;
        const aIsInstalling = new Promise<void>((resolve) => (aHasTheLock = resolve));
        t.mock.method(npm, 'exec', async (command: string, args: string[]) => {
          const isA = args.some((arg) => arg.startsWith('driverA'));
          if (command === 'pack') {
            return {stdout: '', stderr: '', code: 0, json: [{name: 'x', version: '1.0.0'}]};
          }
          if (command === 'view') {
            return {stdout: '', stderr: '', code: 0, json: isA ? {allowScripts: {addon: true}} : {}};
          }
          if (command === 'install' && isA) {
            // npm registers driverA in the home and installs its dependency
            aHasTheLock();
            await new Promise((resolve) => setTimeout(resolve, 50));
            await writePkg(path.join(cwd, 'node_modules', 'driverA', 'node_modules', 'addon'), {
              name: 'addon',
              version: '1.0.0',
            });
            await writePkg(path.join(cwd, 'node_modules', 'driverA'), {
              name: 'driverA',
              appium: {driverName: 'a'},
              dependencies: {addon: '1.0.0'},
              allowScripts: {addon: true},
            });
            await fs.writeFile(
              path.join(cwd, 'package.json'),
              JSON.stringify({...(await readHome(cwd)), devDependencies: {driverA: '1.0.0'}}),
            );
          } else if (command === 'install') {
            seenByB.push((await readHome(cwd)).allowScripts);
          }
          return {stdout: '', stderr: '', code: 0};
        });
        const installA = npm
          .installPackage(cwd, 'driverA', {pkgName: 'driverA', installType: 'npm', hasAppiumDependency: false})
          .catch(() => {});
        // B starts while A is being installed, so B has to wait for the lock
        await aIsInstalling;
        const installB = install(npm, cwd, pkgName);
        await Promise.all([installA, installB]);

        assert.deepStrictEqual(seenByB, [{'addon@1.0.0': true}]);
      });

      it('lets a deny win when the policies of the installed and the new extension collide', async function (t) {
        for (const [installed, incoming, expected] of [
          [false, true, false],
          [true, false, false],
        ]) {
          const {cwd, pkgName} = await createInstalledPackage(t);
          await installDriverA(cwd, {addon: installed}, {addon: '1.0.0'});
          const npm = new NPM();
          const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {'addon@1.0.0': incoming}});

          await install(npm, cwd, pkgName);

          assert.deepStrictEqual(seen.atInstall.allowScripts, {'addon@1.0.0': expected});
        }
      });

      it('restores URL identities as they are and ignores what npm ignores', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const tarball = 'https://registry.example.com/addon/-/addon-1.0.0.tgz';
        await installDriverA(
          cwd,
          {
            [tarball]: true,
            'git+ssh://git@github.com/org/addon.git#abc': true,
            'addon@^1': true,
            'addon@latest': true,
            'addon@1.0.0 || 3.0.0': true,
            'nope@*': true,
          },
          {addon: '1.0.0'},
        );
        const npm = new NPM();
        const {seen} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {other: true}});

        await install(npm, cwd, pkgName);

        assert.deepStrictEqual(seen.atInstall.allowScripts, {
          [tarball]: true,
          'git+ssh://git@github.com/org/addon.git#abc': true,
          'addon@1.0.0': true,
          other: true,
        });
      });

      it('keeps the approvals of the user in .npmrc in force', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const npm = new NPM();
        let atInstall: any;
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            atInstall = await readHome(cwd);
          }
          return command === 'config'
            ? {stdout: 'mine,@scope/mine@1.0.0\n', stderr: '', code: 0}
            : {
                stdout: '',
                stderr: '',
                code: 0,
                ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true, mine: false}}),
              };
        });

        await install(npm, cwd, pkgName);

        // `.npmrc` is ignored by npm once package.json has a policy, so its entries are carried over
        assert.deepStrictEqual(atInstall.allowScripts, {mine: true, '@scope/mine@1.0.0': true, native: true});
        assert.strictEqual((await readHome(cwd)).allowScripts, undefined);
      });

      it('does not ask for .npmrc if the package.json declares a policy', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({allowScripts: {mine: true}}));
        const npm = new NPM();
        const {exec} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});

        await install(npm, cwd, pkgName);

        assert.ok(!exec.mock.calls.some((call) => call.arguments[0] === 'config'));
      });

      it('removes the leftovers of an interrupted installation, but not the genuine entries', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(
          path.join(cwd, 'package.json'),
          JSON.stringify({allowScripts: {mine: true, leftover: true, edited: false}}),
        );
        const journal = path.join(cwd, path.dirname(INSTALL_LOCKFILE_RELATIVE_PATH), 'allow-scripts.pending.json');
        await fs.mkdirp(path.dirname(journal));
        await fs.writeFile(journal, JSON.stringify({added: {leftover: true, edited: true}}));
        const npm = new NPM();
        stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {}});

        await install(npm, cwd, pkgName);

        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {mine: true, edited: false});
        assert.ok(!(await fs.exists(journal)));
      });

      it('stops, and recovers on a retry, if the leftovers of an interrupted installation cannot be removed', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        await fs.writeFile(
          path.join(cwd, 'package.json'),
          JSON.stringify({allowScripts: {mine: true, leftover: true}}),
        );
        const journal = path.join(cwd, path.dirname(INSTALL_LOCKFILE_RELATIVE_PATH), 'allow-scripts.pending.json');
        await fs.mkdirp(path.dirname(journal));
        await fs.writeFile(journal, JSON.stringify({added: {leftover: true}}));
        const npm = new NPM();
        const {exec} = stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});
        const writeFile = fs.writeFile.bind(fs);
        const failing = t.mock.method(fs, 'writeFile', async () => {
          throw new Error('disk is full');
        });

        await assert.rejects(install(npm, cwd, pkgName), /disk is full/);

        // nothing has been changed or installed, and the leftovers are still known
        assert.ok(!exec.mock.calls.some((call) => call.arguments[0] === 'install'));
        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {mine: true, leftover: true});
        assert.deepStrictEqual(JSON.parse(await fs.readFile(journal, 'utf8')), {added: {leftover: true}});

        failing.mock.restore();
        t.mock.method(fs, 'writeFile', writeFile);
        await install(npm, cwd, pkgName);

        assert.deepStrictEqual((await readHome(cwd)).allowScripts, {mine: true});
        assert.ok(!(await fs.exists(journal)));
      });

      it('never writes the package.json in place', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const original = JSON.stringify({devDependencies: {other: '1.0.0'}});
        await fs.writeFile(path.join(cwd, 'package.json'), original);
        const npm = new NPM();
        stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});
        const writeFile = fs.writeFile.bind(fs);
        const targets: string[] = [];
        t.mock.method(fs, 'writeFile', async (file: string, ...rest: any[]) => {
          targets.push(file);
          return await (writeFile as any)(file, ...rest);
        });

        await install(npm, cwd, pkgName);

        assert.ok(targets.length > 0);
        assert.ok(!targets.includes(path.join(cwd, 'package.json')));
        // a failure of the final step leaves the original untouched, with no temporary file around
        t.mock.method(fs, 'rename', async () => {
          throw new Error('interrupted');
        });
        await assert.rejects(install(npm, cwd, pkgName), /interrupted/);
        assert.deepStrictEqual(await readHome(cwd), JSON.parse(original));
        assert.deepStrictEqual(
          (await fs.readdir(cwd)).filter((name) => name.endsWith('.tmp')),
          [],
        );
      });

      it('keeps the permissions of the package.json', {skip: system.isWindows()}, async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const pkgJsonPath = path.join(cwd, 'package.json');
        await fs.writeFile(pkgJsonPath, '{}');
        await fs.chmod(pkgJsonPath, 0o600);
        const npm = new NPM();
        let modeAtInstall: number | undefined;
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            modeAtInstall = (await fs.stat(pkgJsonPath)).mode & 0o777;
          }
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await install(npm, cwd, pkgName);

        assert.strictEqual(modeAtInstall, 0o600);
        assert.strictEqual((await fs.stat(pkgJsonPath)).mode & 0o777, 0o600);
      });

      it(
        'never exposes the manifest through a temporary file with looser permissions',
        {skip: system.isWindows()},
        async function (t) {
          const {cwd, pkgName} = await createInstalledPackage(t);
          const pkgJsonPath = path.join(cwd, 'package.json');
          await fs.writeFile(pkgJsonPath, '{}');
          await fs.chmod(pkgJsonPath, 0o600);
          const npm = new NPM();
          stubExec(npm, t, cwd, {version: '1.0.0', allowScripts: {native: true}});
          const chmod = fs.chmod.bind(fs);
          const modesBeforeChmod: number[] = [];
          t.mock.method(fs, 'chmod', async (file: string, mode: number) => {
            if (file.endsWith('.tmp')) {
              modesBeforeChmod.push((await fs.stat(file)).mode & 0o777);
            }
            return await chmod(file, mode);
          });

          await install(npm, cwd, pkgName);

          assert.ok(modesBeforeChmod.length > 0);
          assert.ok(modesBeforeChmod.every((mode) => mode === 0o600));
        },
      );

      it('keeps a symlinked package.json and updates its target', {skip: system.isWindows()}, async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const realPath = path.join(cwd, 'shared', 'package.json');
        await fs.mkdirp(path.dirname(realPath));
        await fs.writeFile(realPath, JSON.stringify({devDependencies: {other: '1.0.0'}}));
        const linkPath = path.join(cwd, 'package.json');
        await fs.rimraf(linkPath);
        await fs.symlink(realPath, linkPath);
        const npm = new NPM();
        let targetAtInstall: any;
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            targetAtInstall = JSON.parse(await fs.readFile(realPath, 'utf8'));
          }
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await install(npm, cwd, pkgName);

        assert.ok((await fs.lstat(linkPath)).isSymbolicLink());
        assert.deepStrictEqual(targetAtInstall.allowScripts, {native: true});
        assert.deepStrictEqual(JSON.parse(await fs.readFile(realPath, 'utf8')), {devDependencies: {other: '1.0.0'}});
        assert.deepStrictEqual(
          (await fs.readdir(path.dirname(realPath))).filter((n) => n.endsWith('.tmp')),
          [],
        );
      });

      it('journals the added entries while the installation is running', async function (t) {
        const {cwd, pkgName} = await createInstalledPackage(t);
        const journal = path.join(cwd, path.dirname(INSTALL_LOCKFILE_RELATIVE_PATH), 'allow-scripts.pending.json');
        const npm = new NPM();
        let journaled: any;
        t.mock.method(npm, 'exec', async (command: string) => {
          if (command === 'install') {
            journaled = JSON.parse(await fs.readFile(journal, 'utf8'));
          }
          return {
            stdout: '',
            stderr: '',
            code: 0,
            ...mockLookup(command, {version: '1.0.0', allowScripts: {native: true}}),
          };
        });

        await install(npm, cwd, pkgName);

        assert.deepStrictEqual(journaled, {added: {native: true}});
        assert.ok(!(await fs.exists(journal)));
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
        view: {allowScripts: {a: true, b: false}},
      });
      assert.deepStrictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg@^1', 'pkg'), {
        version: '1.2.0',
        allowScripts: {a: true, b: false},
      });
      assert.deepStrictEqual(
        exec.mock.calls.map((call) => call.arguments.slice(0, 2)),
        [
          ['pack', ['pkg@^1', '--dry-run']],
          ['view', ['pkg@1.2.0']],
        ],
      );
    });

    it('reads the manifest and the pack result that npm 12 wraps', async function (t) {
      const {npm} = mockNpm(t, {pack: {pkg: {name: 'pkg', version: '1.2.0'}}, view: [{allowScripts: {a: true}}]});
      assert.deepStrictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg'), {
        version: '1.2.0',
        allowScripts: {a: true},
      });
    });

    it('returns an empty policy if the package declares none', async function (t) {
      const {npm} = mockNpm(t, {pack: [{name: 'pkg', version: '1.2.0'}], view: {name: 'pkg'}});
      assert.deepStrictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg'), {
        version: '1.2.0',
        allowScripts: {},
      });
    });

    it('returns null if npm does not print a version', async function (t) {
      for (const pack of [undefined, [], [{name: 'pkg'}], [{name: 'pkg', version: 'bad'}]]) {
        const {npm} = mockNpm(t, {pack, view: {allowScripts: {a: true}}});
        assert.strictEqual(await npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg'), null);
      }
    });

    it('ignores malformed policies and entries', async function (t) {
      const resolve = async (allowScripts: unknown, wrap = false) =>
        (
          await mockNpm(t, {
            pack: [{name: 'pkg', version: '1.0.0'}],
            view: wrap ? [{allowScripts}] : {allowScripts},
          }).npm.resolveRegistryPackage('/some/cwd', 'pkg', 'pkg')
        )?.allowScripts;
      assert.deepStrictEqual(await resolve(['a']), {});
      // an array that is the value of the field is not the wrapper that npm 12 adds
      assert.deepStrictEqual(await resolve([{a: true}]), {});
      assert.deepStrictEqual(await resolve([{a: true}], true), {});
      assert.deepStrictEqual(await resolve('yes'), {});
      assert.deepStrictEqual(await resolve({ok: true, bad: 'yes', also: 1, '': true}), {ok: true});
    });

    it('returns null if npm fails', async function (t) {
      for (const failing of ['pack', 'view']) {
        const {npm} = mockNpm(t, {
          pack: [{name: 'missing', version: '1.0.0'}],
          view: {allowScripts: {a: true}},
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

  describe('registry lookups', function () {
    const notFound = new Error('npm error code E404');
    const noMatch = new Error('npm error code ETARGET\nnpm error notarget No matching version found');
    const noVersions = new Error('npm error code ENOVERSIONS\nnpm error No versions available for pkg');
    const unrelated = new Error('npm error code ECONNREFUSED');
    const packed = (version: string) => ({json: [{name: 'pkg', version}]});

    describe('resolveVersion()', function () {
      it('returns the version that npm has picked', async function (t) {
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async () => packed('1.2.3'));
        assert.strictEqual(await npm.resolveVersion(process.cwd(), 'pkg@^1'), '1.2.3');
        assert.deepStrictEqual(exec.mock.calls[0].arguments, [
          'pack',
          ['pkg@^1', '--dry-run'],
          {json: true, cwd: process.cwd()},
        ]);
      });

      it('reads the result that npm 12 keys by the package name', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => ({json: {pkg: {name: 'pkg', version: '1.2.3'}}}));
        assert.strictEqual(await npm.resolveVersion(process.cwd(), 'pkg'), '1.2.3');
      });

      it('returns null if npm does not print a version', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => ({json: []}));
        assert.strictEqual(await npm.resolveVersion(process.cwd(), 'pkg'), null);
      });

      for (const error of [notFound, noMatch, noVersions]) {
        it(`returns null for ${error.message.split('\n')[0]}`, async function (t) {
          const npm = new NPM();
          t.mock.method(npm, 'exec', async () => {
            throw error;
          });
          assert.strictEqual(await npm.resolveVersion(process.cwd(), 'pkg'), null);
        });
      }

      it('rethrows other errors', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw unrelated;
        });
        await assert.rejects(npm.resolveVersion(process.cwd(), 'pkg'), unrelated);
      });
    });

    describe('getPackageInfo()', function () {
      const info = async (t: TestContext, json: unknown) => {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => ({json}));
        return await npm.getPackageInfo('pkg', ['x']);
      };

      it('returns the info as is', async function (t) {
        assert.deepStrictEqual(await info(t, {a: 1}), {a: 1});
        assert.deepStrictEqual(await info(t, ['1.0.0']), ['1.0.0']);
        assert.deepStrictEqual(await info(t, undefined), {});
      });

      it('unwraps the object that npm 12 puts into an array', async function (t) {
        assert.deepStrictEqual(await info(t, [{a: 1}]), {a: 1});
      });
    });

    describe('getLatestVersion()', function () {
      it('asks npm for the latest tag, so the configured release age is honored', async function (t) {
        const npm = new NPM();
        // the newest release is too recent, so npm settles for the previous one
        const exec = t.mock.method(npm, 'exec', async () => packed('1.2.2'));
        assert.strictEqual(await npm.getLatestVersion(process.cwd(), 'pkg'), '1.2.2');
        assert.deepStrictEqual(exec.mock.calls[0].arguments[1], ['pkg@latest', '--dry-run']);
      });

      it('resolves with null for an unpublished package', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw notFound;
        });
        assert.strictEqual(await npm.getLatestVersion(process.cwd(), 'pkg'), null);
      });

      it('rethrows other errors', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw unrelated;
        });
        await assert.rejects(npm.getLatestVersion(process.cwd(), 'pkg'), unrelated);
      });
    });

    describe('getLatestSafeUpgradeVersion()', function () {
      it('asks npm for the highest version of the current major', async function (t) {
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async () => packed('1.2.0'));
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.0.0'), '1.2.0');
        assert.deepStrictEqual(exec.mock.calls[0].arguments[1], ['pkg@^1', '--dry-run']);
      });

      it('uses the major of a version that is not a plain semver', async function (t) {
        const npm = new NPM();
        const exec = t.mock.method(npm, 'exec', async () => packed('10.1.0'));
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '10'), '10.1.0');
        assert.deepStrictEqual(exec.mock.calls[0].arguments[1], ['pkg@^10', '--dry-run']);
      });

      it('resolves with null if npm can only offer an older version than the current one', async function (t) {
        const npm = new NPM();
        // e.g. the installed version is more recent than the configured minimum release age allows
        t.mock.method(npm, 'exec', async () => packed('1.0.0'));
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.1.0'), null);
      });

      it('returns the current version if it is the best one', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => packed('1.1.0'));
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.1.0'), '1.1.0');
      });

      it('resolves with null if no version matches', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw noMatch;
        });
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.0.0'), null);
      });

      it('resolves with null for an unpublished package', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw notFound;
        });
        assert.strictEqual(await npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.0.0'), null);
      });

      it('rethrows other errors', async function (t) {
        const npm = new NPM();
        t.mock.method(npm, 'exec', async () => {
          throw unrelated;
        });
        await assert.rejects(npm.getLatestSafeUpgradeVersion(process.cwd(), 'pkg', '1.0.0'), unrelated);
      });

      it('throws if the current version cannot be parsed', async function () {
        await assert.rejects(new NPM().getLatestSafeUpgradeVersion(process.cwd(), 'pkg', ''), /Could not parse/);
      });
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
