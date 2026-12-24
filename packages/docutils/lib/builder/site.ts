/**
 * Runs `mkdocs`, pulling in documentation from the `docs_dir` directory
 * (as configured in `mkdocs.yml`).
 *
 * @module
 */

import path from 'node:path';

import type {TeenProcessExecOptions} from 'teen_process';

import {
  DEFAULT_SERVE_HOST,
  DEFAULT_SERVE_PORT,
  DEFAULT_SITE_DIR,
  NAME_BIN,
  NAME_MKDOCS,
  NAME_MKDOCS_YML,
} from '../constants.js';
import {DocutilsError} from '../error.js';
import {findMkDocsYml, isMkDocsInstalled, readMkDocsYml, requirePython} from '../fs.js';
import {getLogger} from '../logger.js';
import type {SpawnBackgroundProcessOpts} from '../utils/index.js';
import {execWithErrorHandling, relative, spawnBackgroundProcess, stopwatch} from '../utils/index.js';

const log = getLogger('mkdocs');

/**
 * Options for {@linkcode buildSite}.
 */
export interface BuildMkDocsOpts {
  /**
   * Path to `mkdocs.yml`
   */
  mkdocsYml?: string;

  /**
   * Path to output directory. MkDocs resolves a relative path against the directory of `mkdocs.yml`.
   *
   * Ignored when `serve` is `true`, since `mkdocs serve` has no such option.
   */
  siteDir?: string;

  /**
   * MkDocs theme to use
   * @defaultValue 'mkdocs'
   */
  theme?: string;

  /**
   * Current working directory
   * @defaultValue `process.cwd()`
   */
  cwd?: string;

  /**
   * Path to `package.json`
   *
   * Used to find `mkdocs.yml` if unspecified.
   */
  packageJson?: string;

  /**
   * If `true`, run `mkdocs serve` instead of `mkdocs build`
   */
  serve?: boolean;

  /**
   * Port for `mkdocs serve`
   *
   * If neither `port` nor `host` is given, MkDocs uses `dev_addr` from `mkdocs.yml` or its own default.
   * @defaultValue 8000 if only `host` is given
   */
  port?: number;

  /**
   * IP address (IPv4 or IPv6) or `localhost` for `mkdocs serve`; MkDocs rejects other host names
   *
   * If neither `port` nor `host` is given, MkDocs uses `dev_addr` from `mkdocs.yml` or its own default.
   * @defaultValue localhost if only `port` is given
   */
  host?: string;

  /**
   * Extra options for {@linkcode teen_process.exec}
   */
  execOpts?: TeenProcessExecOptions;

  /**
   * Extra options for {@linkcode spawnBackgroundProcess}
   */
  serveOpts?: SpawnBackgroundProcessOpts;
}

/**
 * Runs `mkdocs build` or `mkdocs serve`
 * @param opts
 */
export async function buildSite({
  mkdocsYml: mkDocsYmlPath,
  siteDir,
  cwd = process.cwd(),
  serve = false,
  port,
  host,
  serveOpts,
  execOpts,
}: BuildMkDocsOpts = {}) {
  const stop = stopwatch('build-mkdocs');

  const pythonPath = await requirePython();

  const mkdocsInstalled = await isMkDocsInstalled();
  if (!mkdocsInstalled) {
    throw new DocutilsError(`Could not find MkDocs executable; please run "${NAME_BIN} init"`);
  }

  mkDocsYmlPath = mkDocsYmlPath ? path.resolve(process.cwd(), mkDocsYmlPath) : await findMkDocsYml(cwd);
  if (!mkDocsYmlPath) {
    throw new DocutilsError(`Could not find ${NAME_MKDOCS_YML} from ${cwd}; please run "${NAME_BIN} init"`);
  }
  const mkdocsArgs = ['-f', mkDocsYmlPath];
  if (serve) {
    if (siteDir) {
      log.warn('Ignoring site dir %s: mkdocs serve builds into a temporary directory', siteDir);
    }
    if (port !== undefined || host !== undefined) {
      mkdocsArgs.push('-a', `${host ?? DEFAULT_SERVE_HOST}:${port ?? DEFAULT_SERVE_PORT}`);
    }
    // unsure about how SIGHUP is handled here
    await doServe(pythonPath, mkdocsArgs, serveOpts);
  } else {
    if (siteDir) {
      mkdocsArgs.push('-d', siteDir);
    }
    log.info('Building site...');
    await doBuild(pythonPath, mkdocsArgs, execOpts);
    if (!siteDir) {
      ({site_dir: siteDir} = await readMkDocsYml(mkDocsYmlPath));
      if (siteDir) {
        log.debug('Found site_dir %s', siteDir);
      } else {
        log.warn('No site_dir specified in args or %s; using default site_dir: %s', NAME_MKDOCS_YML, DEFAULT_SITE_DIR);
        siteDir = DEFAULT_SITE_DIR;
      }
    }
    // MkDocs resolves a relative site dir against the directory of mkdocs.yml
    const relSiteDir = relative(cwd, path.resolve(path.dirname(mkDocsYmlPath), siteDir));
    log.success('Finished building site into %s (%dms)', relSiteDir, stop());
  }
}

/**
 * Runs `mkdocs serve`
 * @param pythonPath Path to Python 3 executable
 * @param args Extra args to `mkdocs build`
 * @param opts Extra options for `teen_process.Subprocess.start`
 * @param mkDocsPath Path to `mkdocs` executable
 */
async function doServe(pythonPath: string, args: string[] = [], opts: SpawnBackgroundProcessOpts = {}) {
  const finalArgs = ['-m', NAME_MKDOCS, 'serve', ...args];
  log.debug('Executing %s via: %s, %O', NAME_MKDOCS, pythonPath, finalArgs);
  return spawnBackgroundProcess(pythonPath, finalArgs, opts);
}

/**
 * Runs `mkdocs build`
 * @param pythonPath Path to Python 3 executable
 * @param args Extra args to `mkdocs build`
 * @param opts Extra options to `teen_process.exec`
 */
async function doBuild(pythonPath: string, args: string[] = [], opts: TeenProcessExecOptions = {}) {
  const finalArgs = ['-m', NAME_MKDOCS, 'build', ...args];
  log.debug('Executing %s via: %s, %O', NAME_MKDOCS, pythonPath, finalArgs);
  return await execWithErrorHandling(pythonPath, finalArgs, opts);
}
