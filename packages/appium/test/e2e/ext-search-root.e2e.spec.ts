import assert from 'node:assert/strict';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

import {httpDelete, httpPost} from '@appium/driver-test-support';
import {fs, tempDir} from '@appium/support';

import {
  DRIVER_TYPE,
  EXT_SEARCH_ROOT_ARG,
  EXT_SUBCOMMAND_INSTALL as INSTALL,
  EXT_SUBCOMMAND_LIST as LIST,
  PLUGIN_TYPE,
  SERVER_SUBCOMMAND,
  SETUP_SUBCOMMAND,
} from '../../lib/constants.js';
import {loadExtensions} from '../../lib/extension/index.js';
import {APPIUM_VER} from '../../lib/helpers/build.js';
import {MANIFEST_RELATIVE_PATH} from '../../lib/utils/index.js';
import {FAKE_DRIVER_DIR, FAKE_PLUGIN_DIR, W3C_CAPS} from '../helpers.js';
import {
  type CliArgs,
  installLocalExtension,
  runAppiumJson,
  runAppiumRaw,
  SERVER_START_TEST_TIMEOUT_MS,
  startAppiumServer,
} from './e2e-helpers.js';

interface ListedExtension {
  pkgName: string;
  version: string;
  installPath: string;
}

const NESTED_DRIVER = {
  driverName: 'nested',
  automationName: 'Nested',
  platformNames: ['Nested'],
  mainClass: 'NestedDriver',
};

describe(EXT_SEARCH_ROOT_ARG, {timeout: 150000}, function () {
  let appiumHome: string;
  let workspaceRoot: string;
  let projectRoot: string;

  before(async function () {
    workspaceRoot = await fs.realpath(await tempDir.openDir());
    projectRoot = path.join(workspaceRoot, 'packages', 'my-app');
    await fs.mkdirp(projectRoot);
    await fs.mkdirp(path.join(workspaceRoot, 'node_modules', '@appium'));
    await Promise.all([linkHoistedPackage(FAKE_DRIVER_DIR), linkHoistedPackage(FAKE_PLUGIN_DIR)]);
  });

  beforeEach(async function () {
    appiumHome = await tempDir.openDir();
    await writeProject({
      devDependencies: {'@appium/fake-driver': '*', '@appium/fake-plugin': '*'},
      optionalDependencies: {'not-installed-driver': '*'},
    });
  });

  afterEach(async function () {
    await fs.rimraf(appiumHome);
  });

  after(async function () {
    await fs.rimraf(workspaceRoot);
  });

  async function linkHoistedPackage(packageDir: string): Promise<void> {
    const link = path.join(workspaceRoot, 'node_modules', '@appium', path.basename(packageDir));
    await fs.symlink(packageDir, link, 'junction');
  }

  async function writeProject(dependencies: Record<string, Record<string, string>>): Promise<void> {
    await fs.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({name: 'my-app', ...dependencies}));
  }

  async function writeDriverPackage(packageDir: string, pkg: Record<string, unknown>): Promise<void> {
    await fs.mkdirp(packageDir);
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        version: '1.0.0',
        peerDependencies: {appium: '*'},
        appium: NESTED_DRIVER,
        ...pkg,
      }),
    );
  }

  async function listInstalled(
    type: typeof DRIVER_TYPE | typeof PLUGIN_TYPE,
    args: string[] = [EXT_SEARCH_ROOT_ARG, projectRoot],
  ): Promise<Record<string, ListedExtension>> {
    return (await runAppiumJson(appiumHome, [type, LIST, '--installed', ...args])) as Record<string, ListedExtension>;
  }

  async function runAppium(args: CliArgs): Promise<{stdout: string; stderr: string}> {
    return await runAppiumRaw(appiumHome, args, {});
  }

  async function runAndGetError(args: CliArgs): Promise<string> {
    const result = await runAppium(args);
    assert.ok(result instanceof Error, 'the command must fail');
    return result.stderr;
  }

  it('should list drivers and plugins hoisted to the workspace root', async function () {
    const drivers = await listInstalled(DRIVER_TYPE);
    assert.deepStrictEqual(Object.keys(drivers), ['fake']);
    assert.strictEqual(drivers.fake.pkgName, '@appium/fake-driver');

    const plugins = await listInstalled(PLUGIN_TYPE);
    assert.deepStrictEqual(Object.keys(plugins), ['fake']);
    assert.strictEqual(plugins.fake.pkgName, '@appium/fake-plugin');
  });

  it('should prefer a driver installed next to the project over a hoisted one', async function () {
    const nestedDir = path.join(projectRoot, 'node_modules', 'nested-driver');
    await writeDriverPackage(path.join(workspaceRoot, 'node_modules', 'nested-driver'), {name: 'nested-driver'});
    await writeDriverPackage(nestedDir, {name: 'nested-driver', version: '2.0.0'});
    await writeProject({dependencies: {'nested-driver': '*'}});

    const {nested} = await listInstalled(DRIVER_TYPE);
    assert.strictEqual(nested.version, '2.0.0');
    assert.strictEqual(nested.installPath, nestedDir);
  });

  for (const {kind, exports} of [
    {kind: 'a path', exports: {'./schema.json': './build/schema.json'}},
    {kind: 'the import condition', exports: {'./schema.json': {import: './build/schema.json'}}},
    {kind: 'the require condition', exports: {'./schema.json': {require: './build/schema.json'}}},
    {kind: 'a pattern with nested conditions', exports: {'./*': {node: {import: './build/*'}}}},
  ]) {
    it(`should list a driver that hides its package.json and exports its schema with ${kind}`, async function () {
      const packageDir = path.join(workspaceRoot, 'node_modules', 'esm-driver');
      await writeDriverPackage(packageDir, {
        name: 'esm-driver',
        type: 'module',
        exports: {'.': {import: './build/index.js'}, ...exports},
        appium: {...NESTED_DRIVER, schema: 'schema.json'},
      });
      await fs.mkdirp(path.join(packageDir, 'build'));
      await fs.writeFile(path.join(packageDir, 'build', 'package.json'), JSON.stringify({type: 'module'}));
      await fs.writeFile(
        path.join(packageDir, 'build', 'schema.json'),
        JSON.stringify({type: 'object', title: 'Nested', properties: {port: {type: 'integer'}}}),
      );
      await writeProject({dependencies: {'esm-driver': '*'}});

      assert.strictEqual((await listInstalled(DRIVER_TYPE)).nested.pkgName, 'esm-driver');
    });
  }

  it('should keep extensions installed in APPIUM_HOME and never save the ones of the project', async function () {
    const packageDir = path.join(workspaceRoot, 'local-driver');
    await writeDriverPackage(packageDir, {name: 'local-driver', main: 'index.js'});
    await fs.writeFile(path.join(packageDir, 'index.js'), '');
    await installLocalExtension(appiumHome, DRIVER_TYPE, packageDir);
    const manifestPath = path.join(appiumHome, MANIFEST_RELATIVE_PATH);
    const manifestBefore = await fs.readFile(manifestPath, 'utf8');

    assert.deepStrictEqual(Object.keys(await listInstalled(DRIVER_TYPE)).sort(), ['fake', 'nested']);
    assert.strictEqual(await fs.readFile(manifestPath, 'utf8'), manifestBefore);
    assert.deepStrictEqual(Object.keys(await listInstalled(DRIVER_TYPE, [])), ['nested']);
  });

  it('should report the dependencies which are not installed, except for the optional ones', async function () {
    await writeProject({
      dependencies: {'@appium/fake-driver': '*', 'missing-driver': '*'},
      devDependencies: {'missing-plugin': '*'},
      optionalDependencies: {'not-installed-driver': '*'},
    });

    const {stdout, stderr} = await runAppium([SERVER_SUBCOMMAND, '--show-config', EXT_SEARCH_ROOT_ARG, projectRoot]);
    const warnings = `${stdout}\n${stderr}`.match(/not installed in any 'node_modules' folder.+/g);
    assert.strictEqual(warnings?.length, 1);
    assert.match(warnings[0], /: missing-driver, missing-plugin$/);
    assert.deepStrictEqual(Object.keys(await listInstalled(DRIVER_TYPE)), ['fake']);
  });

  for (const automationNames of [
    ['Foo', 'Foo'],
    ['Foo', 'foo'],
  ]) {
    it(`should reject two drivers of the project with the automationNames ${automationNames.join(' and ')}`, async function () {
      for (const [index, automationName] of automationNames.entries()) {
        await writeDriverPackage(path.join(workspaceRoot, 'node_modules', `driver-${index}`), {
          name: `driver-${index}`,
          appium: {...NESTED_DRIVER, driverName: `driver-${index}`, automationName},
        });
      }
      await writeProject({dependencies: {'driver-0': '*', 'driver-1': '*'}});

      const {stdout, stderr} = await runAppium([DRIVER_TYPE, LIST, '--installed', EXT_SEARCH_ROOT_ARG, projectRoot]);
      assert.match(`${stdout}\n${stderr}`, /Multiple drivers claim support for the same automationName/);
    });
  }

  describe('when the project has an extension that matches one installed in APPIUM_HOME', function () {
    beforeEach(async function () {
      const packageDir = path.join(workspaceRoot, 'home-driver');
      await writeDriverPackage(packageDir, {name: 'home-driver', main: 'index.js'});
      await fs.writeFile(path.join(packageDir, 'index.js'), '');
      await installLocalExtension(appiumHome, DRIVER_TYPE, packageDir);
    });

    async function listWithProjectDriver(metadata: Record<string, unknown>): Promise<string> {
      const packageDir = path.join(workspaceRoot, 'node_modules', 'project-driver');
      await writeDriverPackage(packageDir, {name: 'project-driver', appium: {...NESTED_DRIVER, ...metadata}});
      await writeProject({dependencies: {'project-driver': '*'}});
      const {stdout, stderr} = await runAppium([DRIVER_TYPE, LIST, '--installed', EXT_SEARCH_ROOT_ARG, projectRoot]);
      return `${stdout}\n${stderr}`;
    }

    for (const {match, driverName, automationName} of [
      {match: 'name', driverName: 'nested', automationName: 'Other'},
      {match: 'automationName', driverName: 'renamed', automationName: 'nested'},
    ]) {
      it(`should use the driver of the project with the same ${match} and report it`, async function () {
        const output = await listWithProjectDriver({driverName, automationName});
        assert.match(output, /`project-driver` .+ takes precedence over "nested" \(`home-driver`/);
        assert.deepStrictEqual(output.match(/\S+@1\.0\.0 \[installed.*\]/g), [`${driverName}@1.0.0 [installed (npm)]`]);
      });
    }

    it('should report it also if the extension of the project is not valid', async function () {
      const output = await listWithProjectDriver({schema: 'missing.json'});
      assert.match(output, /`project-driver` .+ takes precedence over "nested" \(`home-driver`/);
      assert.match(output, /"nested" had error and will not be available/);
    });
  });

  describe('when the project cannot be read', function () {
    const missingRoot = path.join('no', 'such', 'project');

    it('should fail', async function () {
      assert.match(
        await runAndGetError([DRIVER_TYPE, LIST, EXT_SEARCH_ROOT_ARG, missingRoot]),
        /Could not read the package\.json of the extension search root/,
      );
    });

    it('should still show the help', async function () {
      const {stdout} = await runAppium([SERVER_SUBCOMMAND, '--help', EXT_SEARCH_ROOT_ARG, missingRoot]);
      assert.match(stdout, /^usage: .+ server /);
    });

    for (const command of [
      [DRIVER_TYPE, INSTALL, 'uiautomator2'],
      [SETUP_SUBCOMMAND, 'mobile'],
    ]) {
      it(`should report that "${command.join(' ')}" does not support the argument`, async function () {
        assert.match(
          await runAndGetError([...command, EXT_SEARCH_ROOT_ARG, missingRoot]),
          new RegExp(`Unrecognized arguments: ${EXT_SEARCH_ROOT_ARG}`),
        );
      });
    }
  });

  describe('when the value is empty', function () {
    for (const command of [
      [SERVER_SUBCOMMAND, '--show-config'],
      [DRIVER_TYPE, LIST],
    ]) {
      it(`should fail for "${command.join(' ')}"`, async function () {
        assert.match(
          await runAndGetError([...command, `${EXT_SEARCH_ROOT_ARG}=`]),
          new RegExp(`argument ${EXT_SEARCH_ROOT_ARG}: the path must not be empty`),
        );
      });
    }

    it('should fail if it is set programmatically', async function () {
      await assert.rejects(loadExtensions(appiumHome, undefined, ''), TypeError);
    });
  });

  it('should show the version even if the argument has no value', async function () {
    const {stdout} = await runAppium(['--version', EXT_SEARCH_ROOT_ARG]);
    assert.strictEqual(stdout.trim(), APPIUM_VER);
  });

  it(
    'should let the server use a driver of the project and its arguments',
    {timeout: SERVER_START_TEST_TIMEOUT_MS},
    async function () {
      const server = await startAppiumServer(appiumHome, [
        EXT_SEARCH_ROOT_ARG,
        projectRoot,
        '--driver-fake-silly-web-server-port',
        '1234',
      ]);
      try {
        const {data} = await httpPost(`${server.url}/session`, {capabilities: W3C_CAPS});
        const {sessionId} = data.value;
        assert.ok(sessionId);
        await httpDelete(`${server.url}/session/${sessionId}`);
      } finally {
        await server.stop();
      }
    },
  );
});
