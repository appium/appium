import Module from 'node:module';
import path from 'node:path';

import {fs, system, util} from '@appium/support';
import type {PackageJson, StringRecord} from '@appium/types';
import * as semver from 'semver';
import {exec} from 'teen_process';
import type {ExecError, TeenProcessExecOptions} from 'teen_process';

import {INSTALL_LOCKFILE_RELATIVE_PATH} from '../constants.js';
import {log} from '../logger.js';

/** Options for {@link NPM.exec} */
export interface ExecOpts {
  /** Current working directory */
  cwd: string;
  /** If true, supply `--json` flag to npm and resolve w/ parsed JSON */
  json?: boolean;
  /** Path to lockfile to use */
  lockFile?: string;
}

/** Options for {@link NPM.installPackage} */
export interface InstallPackageOpts {
  /** Name of the package to install */
  pkgName: string;
  /** Whether to install from a local path or from npm */
  installType?: string;
  /** Whether `cwd` (or an ancestor) already declares a dependency on `appium` */
  hasAppiumDependency: boolean;
}

/** Result of {@link NPM.installPackage} */
export interface NpmInstallReceipt {
  /** Path to installed package */
  installPath: string;
  /** Package data */
  pkg: PackageJson;
}

/** Install script policy of a package: dependency name (optionally `name@version`) -> allowed */
export type AllowScripts = Record<string, boolean>;

/** The exact version npm is going to install, and the install script policy it declares */
export interface ResolvedRegistryPackage {
  version: string;
  allowScripts: AllowScripts;
}

export interface NpmExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
  json?: unknown;
}

interface WindowsNpmCommand {
  node: string;
  cli: string;
}

export class NPM {
  /**
   * Execute `npm` with given args.
   *
   * If the process exits with a nonzero code, the contents of `STDOUT` and `STDERR` will be in the
   * `message` of any rejected error.
   */
  async exec(
    cmd: string,
    args: string[],
    opts: ExecOpts,
    execOpts: Omit<TeenProcessExecOptions, 'cwd'> = {},
  ): Promise<NpmExecResult> {
    const {cwd, json, lockFile} = opts;
    const isWindows = system.isWindows();

    const teenProcessExecOpts: TeenProcessExecOptions = {
      ...execOpts,
      shell: isWindows ? false : execOpts.shell,
      cwd,
    };

    const argsCopy = [cmd, ...args];
    if (json) {
      argsCopy.push('--json');
    }
    let npmCmd = 'npm';
    if (isWindows) {
      const {node, cli} = await this._resolveWindowsNpmCommand(teenProcessExecOpts);
      npmCmd = node;
      argsCopy.unshift(cli);
    }
    type ExecRunnerResult = {stdout: string; stderr: string; code: number | null};
    let runner = async (): Promise<ExecRunnerResult> => await exec(npmCmd, argsCopy, teenProcessExecOpts);
    if (lockFile) {
      const acquireLock = util.getLockFileGuard(lockFile);
      const _runner = runner;
      runner = async () => (await acquireLock(_runner)) as ExecRunnerResult;
    }

    let ret: NpmExecResult;
    try {
      const {stdout, stderr, code} = await runner();
      ret = {stdout, stderr, code};
      try {
        ret.json = JSON.parse(stdout);
      } catch {
        // ignore
      }
    } catch (e) {
      // oxlint-disable-next-line typescript/no-useless-default-assignment -- the process may fail before teen_process adds the streams
      const {stdout = '', stderr = '', code = null} = e as ExecError;
      throw new Error(
        `npm command '${argsCopy.join(
          ' ',
        )}' failed with code ${code}.\n\nSTDOUT:\n${stdout.trim()}\n\nSTDERR:\n${stderr.trim()}`,
        {cause: e},
      );
    }
    return ret;
  }

  /**
   * Gets the latest published version of a package from npm registry.
   *
   * @param cwd - Current working directory for npm command
   * @param pkg - Package name to query
   * @returns Latest version string, or `null` if package not found (e.g. 404)
   */
  async getLatestVersion(cwd: string, pkg: string): Promise<string | null> {
    try {
      const result = await this.exec('view', [pkg, 'dist-tags'], {json: true, cwd});
      const json = result.json as {latest?: string} | undefined;
      return json?.latest ?? null;
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('E404')) {
        throw err;
      }
      return null;
    }
  }

  /**
   * Gets the latest version of a package that is a safe upgrade from the current version
   * (same major, no prereleases). Fetches versions from npm and delegates to
   * {@link NPM.getLatestSafeUpgradeFromVersions}.
   *
   * @param cwd - Current working directory for npm command
   * @param pkg - Package name to query
   * @param curVersion - Current installed version
   * @returns Latest safe upgrade version string, or `null` if none or package not found
   */
  async getLatestSafeUpgradeVersion(cwd: string, pkg: string, curVersion: string): Promise<string | null> {
    try {
      const result = await this.exec('view', [pkg, 'versions'], {json: true, cwd});
      const allVersions = result.json;
      if (!Array.isArray(allVersions)) {
        return null;
      }
      return this.getLatestSafeUpgradeFromVersions(curVersion, allVersions as string[]);
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('E404')) {
        throw err;
      }
      return null;
    }
  }

  /**
   * Runs `npm ls`, optionally for a particular package.
   */
  async list(cwd: string, pkg?: string): Promise<unknown> {
    return (await this.exec('list', pkg ? [pkg] : [], {cwd, json: true})).json;
  }

  /**
   * Given a current version and a list of all versions for a package, return the version which is
   * the highest safely-upgradable version (meaning not crossing any major revision boundaries, and
   * not including any alpha/beta/rc versions)
   */
  getLatestSafeUpgradeFromVersions(curVersion: string, allVersions: string[]): string | null {
    let safeUpgradeVer: semver.SemVer | null = null;
    const curSemver = semver.parse(curVersion) ?? semver.parse(semver.coerce(curVersion));
    if (curSemver === null) {
      throw new Error(`Could not parse current version '${curVersion}'`);
    }
    for (const testVer of allVersions) {
      const testSemver = semver.parse(testVer) ?? semver.parse(semver.coerce(testVer));
      if (
        testSemver === null ||
        testSemver.prerelease.length > 0 ||
        curSemver.compare(testSemver) === 1 ||
        testSemver.major > curSemver.major
      ) {
        continue;
      }
      if (safeUpgradeVer === null || testSemver.compare(safeUpgradeVer) === 1) {
        safeUpgradeVer = testSemver;
      }
    }
    return safeUpgradeVer ? safeUpgradeVer.format() : null;
  }

  /**
   * Resolves a package spec to the exact version that is going to be installed, and reads the
   * install script policy (`allowScripts`) that this version declares for its own dependencies.
   *
   * npm only honors this field of the root project, so for an extension installed into
   * `APPIUM_HOME` it has to be copied there. Returns `null` if the lookup fails (it is best effort
   * and must never break the installation).
   *
   * @param cwd - Current working directory for npm command
   * @param spec - Package spec as given to `npm install`, e.g. `appium-xcuitest-driver@^13`
   * @param pkgName - Name of the package
   */
  async resolveRegistryPackage(cwd: string, spec: string, pkgName: string): Promise<ResolvedRegistryPackage | null> {
    try {
      // npm picks the version itself, so `before`, `engines`, tags and deprecations are all honored
      const {json: packed} = await this.exec('pack', [spec, '--dry-run'], {json: true, cwd});
      const first = (Array.isArray(packed) ? packed[0] : packed) as {version?: unknown} | undefined;
      const version = typeof first?.version === 'string' ? semver.valid(first.version) : null;
      if (!version) {
        return null;
      }
      // The exact version yields a single result, so the output cannot depend on other versions
      const {json} = await this.exec('view', [`${pkgName}@${version}`, 'allowScripts'], {json: true, cwd});
      return {version, allowScripts: sanitizeAllowScripts(json)};
    } catch {
      return null;
    }
  }

  /**
   * Temporarily adds the install script policy declared by the extension to the `package.json` of
   * `APPIUM_HOME`, so npm lets the dependencies it approves run their install scripts. Entries for
   * packages the user has already decided on are skipped: a decision of the user wins over the one
   * of the extension.
   *
   * @returns The names of the added entries, to be removed by {@link _revokeAllowScripts}
   */
  private async _applyDeclaredAllowScripts(
    declared: AllowScripts,
    pkgJsonPath: string,
    pkgJson: Record<string, unknown>,
  ): Promise<string[]> {
    const existing = (pkgJson.allowScripts ?? {}) as AllowScripts;
    // npm lets any matching deny win, so `name@1.0.0: false` would override a user's `name: true`
    const decided = new Set(Object.keys(existing).map(getPackageName));
    const added = Object.entries(declared).filter(([name]) => !decided.has(getPackageName(name)));
    if (!added.length) {
      return [];
    }
    pkgJson.allowScripts = {...existing, ...Object.fromEntries(added)};
    await fs.writeFile(pkgJsonPath, JSON.stringify(pkgJson, null, 2), 'utf8');
    return added.map(([name]) => name);
  }

  /**
   * Collects the install script policies declared by the packages that are already installed into
   * `APPIUM_HOME`, except for `excludePkg` (it is being (re)installed, so its new policy is used).
   * Each entry is pinned to the exact versions of the dependency installed for that package (at any
   * depth of its dependency tree), so it cannot cover other versions pulled in by a later extension.
   */
  private async _readInstalledAllowScripts(
    cwd: string,
    pkgJson: Record<string, unknown>,
    excludePkg: string,
  ): Promise<AllowScripts> {
    const names = new Set<string>();
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const deps = pkgJson[field];
      if (deps && typeof deps === 'object') {
        Object.keys(deps).forEach((name) => names.add(name));
      }
    }
    names.delete(excludePkg);
    const result: AllowScripts = {};
    for (const name of names) {
      try {
        const extDir = path.join(cwd, 'node_modules', name);
        const installed = JSON.parse(await fs.readFile(path.join(extDir, 'package.json'), 'utf8'));
        const policy = sanitizeAllowScripts(installed?.allowScripts);
        if (!Object.keys(policy).length) {
          continue;
        }
        const versions = await collectInstalledVersions(cwd, extDir, new Set(Object.keys(policy).map(getPackageName)));
        for (const [key, allowed] of Object.entries(policy)) {
          const depName = getPackageName(key);
          const range = key.slice(depName.length + 1);
          for (const version of versions.get(depName) ?? []) {
            if (range && semver.validRange(range) && !semver.satisfies(version, range)) {
              continue;
            }
            const pinned = `${depName}@${version}`;
            // a deny is never turned into an allow by another extension
            result[pinned] = allowed && result[pinned] !== false;
          }
        }
      } catch {
        // not installed or unreadable, so there is nothing to keep
      }
    }
    return result;
  }

  /**
   * Removes the entries added by {@link _applyDeclaredAllowScripts}, so the policy of one extension
   * does not leak into the installation of another one. Failures are reported, not thrown.
   */
  private async _revokeAllowScripts(pkgJsonPath: string, names: string[]): Promise<void> {
    if (!names.length) {
      return;
    }
    try {
      // npm has updated the file in the meantime, so read it again
      const pkgJson = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8')) as Record<string, unknown>;
      const allowScripts = {...((pkgJson.allowScripts ?? {}) as AllowScripts)};
      for (const name of names) {
        delete allowScripts[name];
      }
      if (Object.keys(allowScripts).length) {
        pkgJson.allowScripts = allowScripts;
      } else {
        delete pkgJson.allowScripts;
      }
      await fs.writeFile(pkgJsonPath, JSON.stringify(pkgJson, null, 2), 'utf8');
    } catch (err) {
      log.warn(
        `Could not remove the install script policy added by Appium from '${pkgJsonPath}': ${(err as Error).message}. ` +
          `Please remove these 'allowScripts' entries manually: ${names.join(', ')}`,
      );
    }
  }

  /**
   * Installs a package w/ `npm`
   */
  async installPackage(cwd: string, installSpec: string, opts: InstallPackageOpts): Promise<NpmInstallReceipt> {
    const {pkgName, installType, hasAppiumDependency} = opts;
    let installStr = installSpec;
    let declaredAllowScripts: AllowScripts = {};
    if (installType === 'npm') {
      // A read-only lookup, so there is no need to hold the lock for it. The same exact version
      // is used for the policy and for the installation, so they cannot diverge.
      const resolved = await this.resolveRegistryPackage(cwd, installStr, pkgName);
      if (resolved) {
        installStr = `${pkgName}@${resolved.version}`;
        declaredAllowScripts = resolved.allowScripts;
      }
    }

    const installOpts = ['--save-dev', '--no-progress', '--no-audit'];
    if (!hasAppiumDependency) {
      if (process.env.APPIUM_OMIT_PEER_DEPS) {
        installOpts.push('--omit=peer');
      }
      installOpts.push('--save-exact', '--global-style', '--no-package-lock');
    }

    if (installType === 'local') {
      installOpts.push('--install-links=false');
    }

    // The package.json of the Appium home is modified from here on, so no one else may touch it
    const res = await this._withInstallLock(cwd, async () => {
      const dummyPkgPath = path.join(cwd, 'package.json');
      let dummyPkgJson: Record<string, unknown>;
      try {
        dummyPkgJson = JSON.parse(await fs.readFile(dummyPkgPath, 'utf8')) as Record<string, unknown>;
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException;
        if (nodeErr.code === 'ENOENT') {
          dummyPkgJson = {};
          await fs.writeFile(dummyPkgPath, JSON.stringify(dummyPkgJson, null, 2), 'utf8');
        } else {
          throw err;
        }
      }
      // Strict mode checks the whole tree, so the policies of the installed extensions must stay in force
      const installedAllowScripts = await this._readInstalledAllowScripts(cwd, dummyPkgJson, pkgName);
      const addedAllowScripts = await this._applyDeclaredAllowScripts(
        {...installedAllowScripts, ...declaredAllowScripts},
        dummyPkgPath,
        dummyPkgJson,
      );
      try {
        return await this.exec('install', [...installOpts, installStr], {cwd, json: true});
      } finally {
        await this._revokeAllowScripts(dummyPkgPath, addedAllowScripts);
      }
    });

    if (res.json && typeof res.json === 'object' && 'error' in res.json && res.json.error) {
      throw new Error(String((res.json as {error: unknown}).error));
    }

    const pkgJsonPath = await resolveFrom(cwd, `${pkgName}/package.json`);
    try {
      const pkgJson = await fs.readFile(pkgJsonPath, 'utf8');
      const pkg = JSON.parse(pkgJson) as PackageJson;
      return {installPath: path.dirname(pkgJsonPath), pkg};
    } catch (e) {
      throw new Error(
        'The package was not downloaded correctly; its package.json ' +
          'did not exist or was unreadable. We looked for it at ' +
          pkgJsonPath,
        {cause: e},
      );
    }
  }

  /**
   * Uninstalls a package with `npm uninstall`.
   *
   * @param cwd - Current working directory (project root)
   * @param pkg - Package name to uninstall
   */
  async uninstallPackage(cwd: string, pkg: string): Promise<void> {
    // Match installPackage: audit requests are unrelated to removing an extension.
    await this._withInstallLock(cwd, async () => await this.exec('uninstall', [pkg, '--no-audit'], {cwd}));
  }

  /**
   * Fetches package metadata from the npm registry via `npm info`.
   *
   * @param pkg - Npm package spec to query
   * @param entries - Field names to be included into the resulting output. By default all fields are included.
   * @param cwd - Working directory for npm command, which determines the `.npmrc` that is used
   * @returns Package metadata as a record of string values
   */
  async getPackageInfo(pkg: string, entries: string[] = [], cwd: string = process.cwd()): Promise<StringRecord> {
    const result = await this.exec('info', [pkg, ...entries], {
      cwd,
      json: true,
    });
    return (result.json ?? {}) as StringRecord;
  }

  /** Runs the behavior under the "install" lock, which guards everything that modifies the project */
  private async _withInstallLock<T>(cwd: string, behavior: () => Promise<T>): Promise<T> {
    const lockFile = path.join(cwd, INSTALL_LOCKFILE_RELATIVE_PATH);
    await fs.mkdirp(path.dirname(lockFile));
    return await util.getLockFileGuard<T>(lockFile)(behavior);
  }

  /**
   * Resolves the Node executable and npm CLI selected by the Windows shim on PATH.
   *
   * Resolution is intentionally uncached: npm helpers are not on a hot path,
   * and resolving each call avoids cache invalidation and shared-state complexity.
   */
  private async _resolveWindowsNpmCommand(execOpts: TeenProcessExecOptions): Promise<WindowsNpmCommand> {
    const env = {...(execOpts.env ?? process.env)};
    const cwd = execOpts.cwd?.toString() ?? process.cwd();
    let npmShim: string;
    try {
      npmShim = await this._findWindowsExecutable('npm.cmd', cwd, env);
    } catch (cause) {
      throw new Error('Cannot find npm.cmd on PATH. Install npm and ensure its directory is on PATH.', {cause});
    }
    npmShim = await fs.realpath(npmShim);
    return await this._resolveWindowsNpmCommandFromShim(npmShim, {...execOpts, env});
  }

  /** Searches the child working directory and PATH without falling back to the parent environment. */
  private async _findWindowsExecutable(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
    // Node passes only the first lexicographically sorted key for case-insensitive
    // duplicates on Windows (for example PATH and Path).
    const pathKey = Object.keys(env)
      .sort()
      .find((key) => key.toUpperCase() === 'PATH');
    const searchPath = pathKey === undefined ? '' : (env[pathKey] ?? '');
    const directories = [
      cwd,
      ...searchPath.split(path.delimiter).map((entry) => path.resolve(cwd, entry.replace(/^"(.*)"$/, '$1'))),
    ];
    // Start all lookups together, but consume them in PATH order so a match does
    // not wait for slower entries after it. Capture failures immediately, including
    // those from lookups we will not await after finding a match.
    const lookups = [...new Set(directories)].map(async (directory) => {
      try {
        // Absolute candidates prevent which from adding process.cwd() or using
        // process.env.PATH when the supplied PATH is empty.
        const executable = await fs.which(path.resolve(directory, command), {
          pathExt: path.extname(command).toUpperCase(),
          nothrow: true,
        });
        return {executable};
      } catch (error) {
        return {error};
      }
    });
    for (const lookup of lookups) {
      const result = await lookup;
      if ('error' in result) {
        throw result.error;
      }
      if (result.executable) {
        return result.executable;
      }
    }
    throw new Error(`Cannot find ${command} in the supplied search path`);
  }

  /** Resolves the Node executable and npm CLI for a discovered shim, including its global prefix. */
  private async _resolveWindowsNpmCommandFromShim(
    npmShim: string,
    execOpts: TeenProcessExecOptions,
  ): Promise<WindowsNpmCommand> {
    const shimDir = path.dirname(npmShim);
    const adjacentNode = path.join(shimDir, 'node.exe');
    const node = (await fs.exists(adjacentNode))
      ? adjacentNode
      : await this._findWindowsExecutable(
          'node.exe',
          execOpts.cwd?.toString() ?? process.cwd(),
          execOpts.env ?? process.env,
        );
    // Project-local npm shims live in node_modules/.bin and target the sibling npm package.
    const isLocalShim =
      path.basename(shimDir).toLowerCase() === '.bin' &&
      path.basename(path.dirname(shimDir)).toLowerCase() === 'node_modules';
    const npmBin = isLocalShim
      ? path.join(shimDir, '..', 'npm', 'bin')
      : path.join(shimDir, 'node_modules', 'npm', 'bin');
    let npmCli = path.join(npmBin, 'npm-cli.js');
    // Official npm shims prefer a globally updated npm when one exists at the configured prefix.
    const prefixScript = path.join(npmBin, 'npm-prefix.js');
    if (!isLocalShim && (await fs.exists(prefixScript))) {
      const prefix = await this._getWindowsNpmPrefix(node, prefixScript, execOpts);
      const prefixCli = path.join(prefix, 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (prefix && (await fs.exists(prefixCli))) {
        npmCli = prefixCli;
      }
    }
    if (!(await fs.exists(npmCli))) {
      throw new Error(`Cannot find the npm CLI adjacent to '${npmShim}': '${npmCli}'`);
    }
    return {node, cli: npmCli};
  }

  /** Captures the shim's prefix probe independently of the final npm command's output settings. */
  private async _getWindowsNpmPrefix(
    node: string,
    prefixScript: string,
    execOpts: TeenProcessExecOptions,
  ): Promise<string> {
    try {
      const {stdout} = await exec(node, [prefixScript], {
        ...execOpts,
        stdio: 'pipe',
        ignoreOutput: false,
        isBuffer: false,
        encoding: 'utf8',
        logger: undefined,
        maxStdoutBufferSize: undefined,
        maxStderrBufferSize: undefined,
      });
      return stdout.trim();
    } catch (error) {
      const {code, stdout} = error as ExecError;
      // cmd's FOR /F consumes output even on an unsuccessful helper exit.
      // Without a selected prefix, the shim keeps its adjacent CLI.
      // Spawn errors, cancellation and timeouts are not normal helper exits.
      if (typeof code !== 'number' || code === 0 || execOpts.signal?.aborted) {
        throw error;
      }
      return stdout.trim();
    }
  }
}

/**
 * Resolves `moduleId` using Node's module resolution from `fromDirectory`.
 *
 * @param fromDirectory - Directory to resolve from (typically a project or `APPIUM_HOME` root)
 * @param moduleId - Module id or path to resolve (e.g. `semver/package.json`)
 * @returns Resolved module id. Package paths are typically absolute filesystem paths; built-in
 *   modules may resolve to non-absolute ids (e.g. `node:fs`, `fs`).
 * @throws `Error` if Node cannot resolve `moduleId` from `fromDirectory`
 */
export async function resolveFrom(fromDirectory: string, moduleId: string): Promise<string> {
  let resolvedFromDirectory: string;
  try {
    resolvedFromDirectory = await fs.realpath(fromDirectory);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      resolvedFromDirectory = path.resolve(fromDirectory);
    } else {
      throw error;
    }
  }

  const fromFile = path.join(resolvedFromDirectory, 'noop.js');
  const nodeModule = Module as typeof Module & {
    _resolveFilename: (id: string, parent: {id: string; filename: string; paths: string[]}) => string;
    _nodeModulePaths: (from: string) => string[];
  };
  return nodeModule._resolveFilename(moduleId, {
    id: fromFile,
    filename: fromFile,
    paths: nodeModule._nodeModulePaths(resolvedFromDirectory),
  });
}

export const npm = new NPM();

/** Keeps only the well-formed `name: boolean` entries of a declared policy */
function sanitizeAllowScripts(declared: unknown): AllowScripts {
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) {
    return {};
  }
  return Object.fromEntries(Object.entries(declared).filter(([name, allowed]) => name && typeof allowed === 'boolean'));
}

/**
 * Walks the dependency tree of the package installed at `pkgDir` the way Node resolves it (nested
 * `node_modules` first, then the ones of the ancestors up to `root`), and returns the installed
 * versions of the `wanted` packages found in it.
 */
async function collectInstalledVersions(
  root: string,
  pkgDir: string,
  wanted: Set<string>,
): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  const visited = new Set<string>();
  const queue = [pkgDir];
  while (queue.length) {
    const dir = queue.pop() as string;
    if (visited.has(dir)) {
      continue;
    }
    visited.add(dir);
    let manifest: PackageJson;
    try {
      manifest = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    if (dir !== pkgDir && wanted.has(manifest.name ?? '') && semver.valid(manifest.version)) {
      const versions = found.get(manifest.name as string) ?? new Set<string>();
      found.set(manifest.name as string, versions.add(manifest.version as string));
    }
    const nodeModulesDirs = [path.join(dir, 'node_modules')];
    for (let d = dir; d !== root && path.dirname(d) !== d;) {
      d = path.dirname(d);
      if (path.basename(d) === 'node_modules') {
        nodeModulesDirs.push(d);
      }
    }
    const deps = new Set(
      [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies].flatMap((x) =>
        Object.keys(x ?? {}),
      ),
    );
    for (const dep of deps) {
      for (const nodeModules of nodeModulesDirs) {
        const candidate = path.join(nodeModules, dep);
        if (await fs.exists(path.join(candidate, 'package.json'))) {
          queue.push(candidate);
          break;
        }
      }
    }
  }
  return found;
}

/** Package name of a policy key, which is `name` or `name@versions` (the name may be scoped) */
function getPackageName(key: string): string {
  const idx = key.indexOf('@', 1);
  return idx < 0 ? key : key.slice(0, idx);
}
