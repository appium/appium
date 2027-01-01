/**
 * Functions which touch the filesystem
 * @module
 */

import path from 'node:path';

import {fs, util} from '@appium/support';
import type {JsonValue, PackageJson} from '@appium/types';
import {exec} from 'teen_process';
import * as YAML from 'yaml';

import {
  MESSAGE_PYTHON_MISSING,
  NAME_MIKE,
  NAME_MKDOCS,
  NAME_MKDOCS_YML,
  NAME_PACKAGE_JSON,
  NAME_PYTHON,
} from './constants.js';
import {DocutilsError} from './error.js';
import {getLogger} from './logger.js';
import type {MkDocsYml} from './model.js';
import {findPackageRoot, type NormalizedPackageJson, mergeDefaultsDeep, readPackage} from './utils/index.js';

const log = getLogger('fs');

/**
 * Parses the content of a MkDocs config file
 *
 * Only the booleans of YAML 1.1 are added. The complete 1.1 schema of `yaml` would also read
 * strings such as `.` (as in `base_path: .`) as numbers, which MkDocs does not. Keys always stay
 * strings, so a page title such as `No` in `nav` is kept. A complex key such as `? [a, b]` throws.
 *
 * Writing the result back is lossy:
 * - Comments are dropped.
 * - Custom tags lose the tag and keep only their value: `!!python/name:x` becomes `""`,
 *   `!ENV FOO` becomes `"FOO"`, and `!ENV [COPY, "none"]` becomes a plain list.
 * - A `<<` merge key is read as a plain `<<` key and written back as `"<<": *a1`. PyYAML only
 *   merges a plain `<<`, so the merge is lost.
 * - Unquoted dates become strings, and `012` (octal in YAML 1.1) becomes `12`.
 * - Plain scalars that the YAML 1.2 core schema and PyYAML read differently can change type:
 *   `1e3` and `0o17` become numbers, and `1_000` is written back as `"1_000"`.
 *
 * Other exotic scalars are out of scope.
 * @param content YAML string
 * @returns Parsed value
 */
export const parseMkDocsYaml = <T extends JsonValue>(content: string): T =>
  YAML.parse(content, {customTags: [YAML_1_1_BOOLEAN], stringKeys: true});

/**
 * Stringifies a thing into a YAML
 *
 * Strings which a YAML 1.1 parser (like the one of MkDocs) would read as another type are quoted.
 * @param value Something to yamlify
 * @returns Some nice YAML 4 u
 */
export const stringifyYaml = (value: JsonValue): string =>
  YAML.stringify(value, undefined, {indent: 2, compat: 'yaml-1.1'});

/**
 * Pretty-stringifies a JSON value
 * @param value Something to stringify
 * @returns JSON string
 */
export const stringifyJson = (value: JsonValue): string => JSON.stringify(value, undefined, 2);

/**
 * Finds a file from `cwd`. Searches up to the package root (dir containing `package.json`).
 *
 * @param filename Filename to look for
 * @param cwd Dir it should be in
 * @returns
 */
export async function findInPkgDir(filename: string, cwd = process.cwd()): Promise<string | undefined> {
  try {
    return path.join(await findPkgDir(cwd), filename);
  } catch {
    return undefined;
  }
}

/**
 * Finds an `mkdocs.yml`, expected to be a sibling of `package.json`
 *
 * Caches the result.
 * @param cwd - Current working directory
 * @returns Path to `mkdocs.yml`
 */
export const findMkDocsYml = util.memoize(async (cwd = process.cwd()) => await findInPkgDir(NAME_MKDOCS_YML, cwd));

/**
 * Given a directory to start from, reads a `package.json` file and returns its path and contents
 */
export const readPackageJson = util.memoize(_readPkgJson);

/**
 * Reads a JSON file and parses it
 */
export const readJson = util.memoize(async <T extends JsonValue>(filepath: string): Promise<T> =>
  JSON.parse(await fs.readFile(filepath, 'utf8')),
);

/**
 * Writes a string to a file
 * @param filepath - Path to file
 * @param content - File contents
 */
export function writeFileString(filepath: string, content: string) {
  return fs.writeFile(filepath, content, {
    encoding: 'utf8',
  });
}

/**
 * Check if `mkdocs` is installed
 */
export const isMkDocsInstalled = util.memoize(async (): Promise<boolean> => {
  // see if it's in PATH
  const mkDocsPath = await cachedWhich(NAME_MKDOCS, {nothrow: true});
  if (mkDocsPath) {
    return true;
  }
  // if it isn't, it should be invokable via `python -m`
  const pythonPath = await findPython();
  if (!pythonPath) {
    return false;
  }
  try {
    // without a command, MkDocs shows its help and may exit with an error code
    await exec(pythonPath, ['-m', NAME_MKDOCS, '--version']);
    return true;
  } catch {
    return false;
  }
});

/**
 * `mike` cannot be invoked via `python -m`, so we need to find the script.
 */
export const findMike = async () => {
  // see if it's in PATH
  let mikePath = await cachedWhich(NAME_MIKE, {nothrow: true});
  if (mikePath) {
    return mikePath;
  }
  // if it isn't, it may be in a user dir
  const pythonPath = await findPython();
  if (!pythonPath) {
    return;
  }
  try {
    // the user dir can be found this way.
    // usually it's something like ~/.local
    const {stdout} = await exec(pythonPath, ['-m', 'site', '--user-base']);
    if (stdout) {
      mikePath = path.join(stdout.trim(), 'bin', 'mike');
      if (await fs.isExecutable(mikePath)) {
        return mikePath;
      }
    }
  } catch {}
};

/**
 * Prefer the active virtual environment's `python` on PATH. Windows virtual
 * environments may not provide `python3`, so that name can resolve outside the environment.
 * Otherwise prefer `python3`, since `python` could be Python 2.
 */
export const findPython = util.memoize(async (): Promise<string | null> => {
  const venv = process.env.VIRTUAL_ENV;
  if (venv) {
    const python = await whichPython();
    const binDir = path.join(venv, process.platform === 'win32' ? 'Scripts' : 'bin');
    if (python && path.relative(binDir, path.dirname(python)) === '') {
      return python;
    }
  }
  return (await whichPython3()) ?? (await whichPython());
});

/**
 * Check if a path to Python exists, otherwise raise DocutilsError
 */
export async function requirePython(pythonPath?: string): Promise<string> {
  const foundPythonPath = pythonPath ?? (await findPython());
  if (!foundPythonPath) {
    throw new DocutilsError(MESSAGE_PYTHON_MISSING);
  }
  return foundPythonPath;
}

/**
 * Reads an `mkdocs.yml` file, merges inherited configs, and returns the result. The result is cached.
 *
 * **IMPORTANT**: `site_dir` and inherited `docs_dir` values are resolved to absolute paths. Like in MkDocs,
 * they are relative to the directory of `filepath`, even if an inherited config in another directory sets them.
 * @param filepath Path to an `mkdocs.yml` file
 * @returns Parsed `mkdocs.yml` file
 */
export const readMkDocsYml: (filepath: string, cwd?: string) => Promise<MkDocsYml> = util.memoize(
  async (filepath: string, cwd = process.cwd()): Promise<MkDocsYml> => {
    // The parsed files are cached and shared between projects, so only copies may be changed
    let mkDocsYml: MkDocsYml = {...((await readYaml(filepath)) as MkDocsYml)};
    if (mkDocsYml.site_dir) {
      mkDocsYml.site_dir = path.resolve(cwd, path.dirname(filepath), mkDocsYml.site_dir);
    }
    if (mkDocsYml.INHERIT) {
      let inheritPath: string | undefined = path.resolve(path.dirname(filepath), mkDocsYml.INHERIT);
      while (inheritPath) {
        const inheritYml: MkDocsYml = {...((await readYaml(inheritPath)) as MkDocsYml)};
        if (inheritYml.site_dir) {
          inheritYml.site_dir = path.resolve(cwd, path.dirname(filepath), inheritYml.site_dir);
          log.debug('Resolved site_dir to %s', inheritYml.site_dir);
        }
        if (inheritYml.docs_dir) {
          inheritYml.docs_dir = path.resolve(cwd, path.dirname(filepath), inheritYml.docs_dir);
          log.debug('Resolved docs_dir to %s', inheritYml.docs_dir);
        }
        mkDocsYml = mergeDefaultsDeep(mkDocsYml, inheritYml);
        inheritPath = inheritYml.INHERIT ? path.resolve(path.dirname(inheritPath), inheritYml.INHERIT) : undefined;
      }
    }
    return mkDocsYml;
  },
);

/**
 * Booleans of YAML 1.1 which YAML 1.2 reads as strings. MkDocs reads them as booleans.
 */
const YAML_1_1_BOOLEAN: YAML.ScalarTag = {
  tag: 'tag:yaml.org,2002:bool',
  default: true,
  test: /^(?:yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF)$/,
  resolve: (value) => /^(?:yes|on)$/i.test(value),
};

type WhichFunction = (cmd: string, opts?: {nothrow: boolean}) => Promise<string | null>;

/**
 * Finds path to closest `package.json`
 *
 * Caches result
 */
const findPkgDir = util.memoize(findPackageRoot);

/**
 * Reads a YAML file, parses it and caches the result
 */
const readYaml = util.memoize(async (filepath: string) =>
  YAML.parse(await fs.readFile(filepath, 'utf8'), {
    prettyErrors: false,
    logLevel: 'silent',
  }),
);

/**
 * Given a directory path, finds closest `package.json` and reads it.
 * @param cwd - Current working directory
 * @param normalize - Whether or not to normalize the result. Defaults to `true`.
 * @returns A {@linkcode PackageJson} object if `normalize` is `false`, otherwise a {@linkcode NormalizedPackageJson} object
 */
async function _readPkgJson(cwd: string, normalize?: true): Promise<{pkgPath: string; pkg: NormalizedPackageJson}>;
async function _readPkgJson(cwd: string, normalize: false): Promise<{pkgPath: string; pkg: PackageJson}>;
async function _readPkgJson(
  cwd: string,
  normalize?: boolean,
): Promise<{pkgPath: string; pkg: PackageJson | NormalizedPackageJson}> {
  let pkgDir: string;
  try {
    pkgDir = await findPkgDir(cwd);
  } catch {
    throw new DocutilsError(
      `Could not find a ${NAME_PACKAGE_JSON} near ${cwd}; please create it before using this utility`,
    );
  }
  const pkgPath = path.join(pkgDir, NAME_PACKAGE_JSON);
  log.debug('Found `package.json` at %s', pkgPath);
  const pkg = await readPackage({cwd: pkgDir, normalize: normalize !== false});
  return {pkg, pkgPath};
}

/**
 * `which` with memoization
 */
const cachedWhich = util.memoize(fs.which as WhichFunction);

/**
 * Finds `python` executable
 */
const whichPython = async () => await cachedWhich(NAME_PYTHON, {nothrow: true});

/**
 * Finds `python3` executable
 */
const whichPython3 = async () => await cachedWhich(`${NAME_PYTHON}3`, {nothrow: true});
