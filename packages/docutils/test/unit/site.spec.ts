import assert from 'node:assert/strict';
import path from 'node:path';
import {before, beforeEach, describe, it, mock} from 'node:test';
import {format} from 'node:util';

import type * as SiteModule from '../../lib/builder/site.js';
import {DEFAULT_SITE_DIR, NAME_BIN, NAME_MKDOCS_YML} from '../../lib/constants.js';
import {DocutilsError} from '../../lib/error.js';
import * as docutilsFs from '../../lib/fs.js';
import * as logger from '../../lib/logger.js';
import * as utils from '../../lib/utils/index.js';

const PYTHON_PATH = '/usr/local/bin/python3';
const PROJECT_DIR = path.resolve('/project');
const MKDOCS_YML_PATH = path.join(PROJECT_DIR, NAME_MKDOCS_YML);
const WORK_DIR = path.resolve('/work');

/** Matches the hint to run `appium-docs init` */
const INIT_HINT = new RegExp(`${NAME_BIN} init`);

type LogLevel = 'debug' | 'info' | 'warn' | 'success';
/** The call signature of a function, without extra members such as the `cache` of a memoized one */
type Signature<T extends (...args: any[]) => any> = (...args: Parameters<T>) => ReturnType<T>;

describe('buildSite', function () {
  const requirePython = mock.fn<typeof docutilsFs.requirePython>();
  const isMkDocsInstalled = mock.fn<Signature<typeof docutilsFs.isMkDocsInstalled>>();
  const findMkDocsYml = mock.fn<Signature<typeof docutilsFs.findMkDocsYml>>();
  const readMkDocsYml = mock.fn<typeof docutilsFs.readMkDocsYml>();
  const execWithErrorHandling = mock.fn<typeof utils.execWithErrorHandling>();
  const spawnBackgroundProcess = mock.fn<typeof utils.spawnBackgroundProcess>();
  const logs: [LogLevel, string][] = [];

  let buildSite: typeof SiteModule.buildSite;

  before(async function () {
    const record =
      (level: LogLevel) =>
      (...args: unknown[]) => {
        logs.push([level, format(...args)]);
      };
    const log = {debug: record('debug'), info: record('info'), warn: record('warn'), success: record('success')};
    mock.module('../../lib/logger.js', {namedExports: {...logger, getLogger: () => log}});
    mock.module('../../lib/fs.js', {
      namedExports: {...docutilsFs, requirePython, isMkDocsInstalled, findMkDocsYml, readMkDocsYml},
    });
    mock.module('../../lib/utils/index.js', {
      namedExports: {...utils, execWithErrorHandling, spawnBackgroundProcess},
    });
    ({buildSite} = await import('../../lib/builder/site.js'));
  });

  beforeEach(function () {
    logs.length = 0;
    for (const fn of [
      requirePython,
      isMkDocsInstalled,
      findMkDocsYml,
      readMkDocsYml,
      execWithErrorHandling,
      spawnBackgroundProcess,
    ]) {
      fn.mock.resetCalls();
    }
    requirePython.mock.mockImplementation(async () => PYTHON_PATH);
    isMkDocsInstalled.mock.mockImplementation(async () => true);
    findMkDocsYml.mock.mockImplementation(async () => MKDOCS_YML_PATH);
    readMkDocsYml.mock.mockImplementation(async () => ({site_name: 'My Docs'}));
    execWithErrorHandling.mock.mockImplementation(async () => ({stdout: '', stderr: '', code: 0}));
    spawnBackgroundProcess.mock.mockImplementation(async () => undefined);
  });

  /** Arguments of every `execWithErrorHandling` call */
  function execCalls() {
    return execWithErrorHandling.mock.calls.map((call) => call.arguments);
  }

  function messages(level: LogLevel) {
    return logs.filter(([lvl]) => lvl === level).map(([, msg]) => msg);
  }

  describe('build', function () {
    it('should run mkdocs build with the found mkdocs.yml and execOpts', async function () {
      const execOpts = {timeout: 1000};
      await buildSite({cwd: WORK_DIR, execOpts});

      assert.deepEqual(
        findMkDocsYml.mock.calls.map((call) => call.arguments),
        [[WORK_DIR]],
      );
      assert.deepEqual(execCalls(), [[PYTHON_PATH, ['-m', 'mkdocs', 'build', '-f', MKDOCS_YML_PATH], execOpts]]);
      assert.equal(spawnBackgroundProcess.mock.callCount(), 0);
    });

    it('should look for mkdocs.yml from the process working directory when cwd is not given', async function () {
      await buildSite();

      assert.deepEqual(
        findMkDocsYml.mock.calls.map((call) => call.arguments),
        [[process.cwd()]],
      );
      assert.deepEqual(execCalls(), [[PYTHON_PATH, ['-m', 'mkdocs', 'build', '-f', MKDOCS_YML_PATH], {}]]);
    });

    it('should resolve a relative mkdocs.yml against the process working directory and not search for one', async function () {
      // Pins current behaviour: the `cwd` option is not used to resolve `mkdocsYml` (the CLI always passes an absolute path)
      await buildSite({cwd: WORK_DIR, mkdocsYml: path.join('docs', NAME_MKDOCS_YML)});

      assert.equal(findMkDocsYml.mock.callCount(), 0);
      assert.deepEqual(execCalls(), [
        [PYTHON_PATH, ['-m', 'mkdocs', 'build', '-f', path.resolve(process.cwd(), 'docs', NAME_MKDOCS_YML)], {}],
      ]);
    });

    it('should pass siteDir as `-d` and report it relative to cwd without reading mkdocs.yml', async function () {
      const siteDir = path.join(WORK_DIR, 'out');
      await buildSite({cwd: WORK_DIR, siteDir});

      assert.deepEqual(execCalls(), [
        [PYTHON_PATH, ['-m', 'mkdocs', 'build', '-f', MKDOCS_YML_PATH, '-d', siteDir], {}],
      ]);
      assert.equal(readMkDocsYml.mock.callCount(), 0);
      const [success] = messages('success');
      assert.match(
        success ?? '',
        new RegExp(`^Finished building site into ${escapeRegExp(`.${path.sep}out`)} \\(\\d+ms\\)$`),
      );
    });

    it('should report the site_dir from mkdocs.yml relative to the directory of mkdocs.yml', async function () {
      // readMkDocsYml always returns site_dir resolved against the directory of mkdocs.yml
      readMkDocsYml.mock.mockImplementation(async () => ({site_dir: path.join(PROJECT_DIR, 'public')}));
      await buildSite({cwd: WORK_DIR});

      assert.deepEqual(
        readMkDocsYml.mock.calls.map((call) => call.arguments),
        [[MKDOCS_YML_PATH]],
      );
      assert.deepEqual(execCalls(), [[PYTHON_PATH, ['-m', 'mkdocs', 'build', '-f', MKDOCS_YML_PATH], {}]]);
      assert.deepEqual(messages('warn'), []);
      assert.match(messages('success')[0] ?? '', new RegExp(`into ${escapeRegExp(`.${path.sep}public`)} `));
    });

    it('should warn about the default site dir when neither siteDir nor site_dir is set', async function () {
      await buildSite({cwd: WORK_DIR});

      const warnings = messages('warn');
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? '', new RegExp(`using default site_dir: ${DEFAULT_SITE_DIR}$`));
      // The reported path is not checked: it resolves the default against the process working directory
      assert.equal(messages('success').length, 1);
    });

    it('should reject with the exec error and not report success when mkdocs build fails', async function () {
      const err = new Error('mkdocs build failed');
      execWithErrorHandling.mock.mockImplementation(async () => {
        throw err;
      });

      await assert.rejects(buildSite({cwd: WORK_DIR}), err);
      assert.deepEqual(messages('success'), []);
      assert.equal(readMkDocsYml.mock.callCount(), 0);
    });
  });

  describe('serve', function () {
    it('should run mkdocs serve in the background with siteDir and serveOpts instead of building', async function () {
      const serveOpts = {cwd: WORK_DIR};
      const siteDir = path.join(WORK_DIR, 'out');
      await buildSite({cwd: WORK_DIR, serve: true, siteDir, serveOpts, execOpts: {timeout: 1000}});

      assert.deepEqual(
        spawnBackgroundProcess.mock.calls.map((call) => call.arguments),
        [[PYTHON_PATH, ['-m', 'mkdocs', 'serve', '-f', MKDOCS_YML_PATH, '-d', siteDir], serveOpts]],
      );
      assert.equal(execWithErrorHandling.mock.callCount(), 0);
      assert.equal(readMkDocsYml.mock.callCount(), 0);
      assert.deepEqual(messages('success'), []);
    });

    it('should reject with the error when the serve process cannot be started', async function () {
      const err = new Error('spawn python3 ENOENT');
      spawnBackgroundProcess.mock.mockImplementation(async () => {
        throw err;
      });

      await assert.rejects(buildSite({cwd: WORK_DIR, serve: true}), err);
    });

    it('should pass empty serve options when serveOpts is not given', async function () {
      await buildSite({cwd: WORK_DIR, serve: true});

      assert.deepEqual(
        spawnBackgroundProcess.mock.calls.map((call) => call.arguments),
        [[PYTHON_PATH, ['-m', 'mkdocs', 'serve', '-f', MKDOCS_YML_PATH], {}]],
      );
    });
  });

  describe('preconditions', function () {
    it('should reject with the Python lookup error before checking for MkDocs', async function () {
      const err = new DocutilsError('Could not find Python 3.x in PATH');
      requirePython.mock.mockImplementation(async () => {
        throw err;
      });

      await assert.rejects(buildSite({cwd: WORK_DIR}), err);
      assert.equal(isMkDocsInstalled.mock.callCount(), 0);
      assert.equal(execWithErrorHandling.mock.callCount(), 0);
    });

    it('should reject with a hint to run init when MkDocs is not installed', async function () {
      isMkDocsInstalled.mock.mockImplementation(async () => false);

      await assert.rejects(buildSite({cwd: WORK_DIR}), (err: unknown) => {
        assert.ok(err instanceof DocutilsError);
        assert.match(err.message, /Could not find MkDocs executable/);
        assert.match(err.message, INIT_HINT);
        return true;
      });
      assert.equal(findMkDocsYml.mock.callCount(), 0);
      assert.equal(execWithErrorHandling.mock.callCount(), 0);
      assert.equal(spawnBackgroundProcess.mock.callCount(), 0);
    });

    it('should reject with a hint to run init when no mkdocs.yml is found from cwd', async function () {
      findMkDocsYml.mock.mockImplementation(async () => undefined);

      await assert.rejects(buildSite({cwd: WORK_DIR}), (err: unknown) => {
        assert.ok(err instanceof DocutilsError);
        assert.match(err.message, new RegExp(`Could not find ${NAME_MKDOCS_YML} from ${escapeRegExp(WORK_DIR)}`));
        assert.match(err.message, INIT_HINT);
        return true;
      });
      assert.equal(execWithErrorHandling.mock.callCount(), 0);
      assert.equal(spawnBackgroundProcess.mock.callCount(), 0);
    });
  });
});

/** Escapes a string for use in a RegExp */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
