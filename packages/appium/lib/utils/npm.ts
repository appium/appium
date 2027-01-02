import {randomUUID} from 'node:crypto';
import Module from 'node:module';
import path from 'node:path';

import {fs, system, util} from '@appium/support';
import type {PackageJson, StringRecord} from '@appium/types';
import * as semver from 'semver';
import {exec} from 'teen_process';
import type {ExecError, TeenProcessExecOptions} from 'teen_process';

import {INSTALL_LOCKFILE_RELATIVE_PATH} from '../constants.js';
import {log} from '../logger.js';
import {parsePackageJsonContents} from './read-package.js';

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
   * Resolves a package spec to the exact version that npm would install under its active
   * configuration: tags, `engines`, deprecations, `before` and `min-release-age` are all honored,
   * unlike the plain registry metadata (`npm view`), which lists the versions that are too recent.
   *
   * @param cwd - Current working directory for npm command, which determines the `.npmrc` that is used
   * @param spec - Package spec as given to `npm install`, e.g. `appium-xcuitest-driver@^13`
   * @returns Exact version, or `null` if the package or a matching version does not exist
   */
  async resolveVersion(cwd: string, spec: string): Promise<string | null> {
    try {
      const {json: packed} = await this.exec('pack', [spec, '--dry-run'], {json: true, cwd});
      // npm >= 12 keys the result by package name instead of returning an array
      const entry = (Array.isArray(packed) ? packed[0] : packed) as Record<string, unknown> | undefined;
      const first = (typeof entry?.version === 'string' ? entry : Object.values(entry ?? {})[0]) as
        | {version?: unknown}
        | undefined;
      return typeof first?.version === 'string' ? semver.valid(first.version) : null;
    } catch (err) {
      if (!(err instanceof Error) || !/\b(E404|ETARGET|ENOVERSIONS)\b/.test(err.message)) {
        throw err;
      }
      return null;
    }
  }

  /**
   * Gets the latest version of a package that npm would install from the registry.
   *
   * @param cwd - Current working directory for npm command
   * @param pkg - Package name to query
   * @returns Latest version string, or `null` if package not found (e.g. 404)
   */
  async getLatestVersion(cwd: string, pkg: string): Promise<string | null> {
    return await this.resolveVersion(cwd, `${pkg}@latest`);
  }

  /**
   * Gets the latest version of a package that is a safe upgrade from the current version
   * (same major, no prereleases), and that npm would install from the registry.
   *
   * @param cwd - Current working directory for npm command
   * @param pkg - Package name to query
   * @param curVersion - Current installed version
   * @returns Latest safe upgrade version string, or `null` if none or package not found
   */
  async getLatestSafeUpgradeVersion(cwd: string, pkg: string, curVersion: string): Promise<string | null> {
    const curSemver = semver.parse(curVersion) ?? semver.parse(semver.coerce(curVersion));
    if (curSemver === null) {
      throw new Error(`Could not parse current version '${curVersion}'`);
    }
    const version = await this.resolveVersion(cwd, `${pkg}@^${curSemver.major}`);
    // npm may have to settle for an older release than the current one (e.g. `min-release-age`)
    return version && semver.gte(version, curSemver) ? version : null;
  }

  /**
   * Runs `npm ls`, optionally for a particular package.
   */
  async list(cwd: string, pkg?: string): Promise<unknown> {
    return (await this.exec('list', pkg ? [pkg] : [], {cwd, json: true})).json;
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
      const version = await this.resolveVersion(cwd, spec);
      if (!version) {
        return null;
      }
      // The exact version yields a single result. The whole manifest is read: npm 12 wraps it into
      // an array, but a field keeps its own type, so a malformed policy stays distinguishable
      const {json} = await this.exec('view', [`${pkgName}@${version}`], {json: true, cwd});
      const manifest = (Array.isArray(json) && json.length === 1 ? json[0] : json) as
        | {allowScripts?: unknown}
        | undefined;
      return {version, allowScripts: sanitizeAllowScripts(manifest?.allowScripts)};
    } catch {
      return null;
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
          await writeJsonAtomic(dummyPkgPath, dummyPkgJson);
        } else {
          throw err;
        }
      }
      // Strict mode checks the whole tree, so the policies of the installed extensions must stay in force
      const installedAllowScripts = await this._readInstalledAllowScripts(cwd, dummyPkgJson, pkgName);
      const addedAllowScripts = await this._applyDeclaredAllowScripts(
        cwd,
        mergePolicies(installedAllowScripts, declaredAllowScripts),
        dummyPkgPath,
        dummyPkgJson,
      );
      try {
        return await this.exec('install', [...installOpts, installStr], {cwd, json: true});
      } finally {
        await this._revokeAllowScripts(cwd, dummyPkgPath, addedAllowScripts);
      }
    });

    if (res.json && typeof res.json === 'object' && 'error' in res.json && res.json.error) {
      throw new Error(String((res.json as {error: unknown}).error));
    }

    const pkgJsonPath = await resolveFrom(cwd, `${pkgName}/package.json`);
    try {
      const pkgJson = await fs.readFile(pkgJsonPath, 'utf8');
      const pkg = parsePackageJsonContents(pkgJson) as PackageJson;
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
    return (unwrapSingleObject(result.json) ?? {}) as StringRecord;
  }

  /**
   * Temporarily adds the install script policy declared by the extension to the `package.json` of
   * `APPIUM_HOME`, so npm lets the dependencies it approves run their install scripts. Entries for
   * packages the user has already decided on are skipped: a decision of the user wins over the one
   * of the extension. The added entries are journaled, so they can be removed even if Appium dies
   * before it does so.
   *
   * @returns The added entries, to be removed by {@link _revokeAllowScripts}
   */
  private async _applyDeclaredAllowScripts(
    cwd: string,
    declared: AllowScripts,
    pkgJsonPath: string,
    pkgJson: Record<string, unknown>,
  ): Promise<AllowScripts> {
    if (!Object.keys(declared).length) {
      return {};
    }
    const existing = sanitizeAllowScripts(pkgJson.allowScripts);
    // npm uses one policy source only, so a non-empty `package.json` policy hides the `.npmrc` one
    const userEntries = Object.keys(existing).length ? {} : await this._readNpmrcAllowScripts(cwd);
    // npm lets any matching deny win, so `name@1.0.0: false` would override a user's `name: true`
    const decided = new Set(Object.keys({...existing, ...userEntries}).map(getPolicyKeyId));
    const added = Object.entries(declared).filter(([key]) => !decided.has(getPolicyKeyId(key)));
    if (!added.length) {
      return {};
    }
    const addedEntries = {...userEntries, ...Object.fromEntries(added)};
    await writeJsonAtomic(this._getAllowScriptsJournalPath(cwd), {added: addedEntries});
    pkgJson.allowScripts = {...existing, ...addedEntries};
    await writeJsonAtomic(pkgJsonPath, pkgJson);
    return addedEntries;
  }

  /** The `allow-scripts` approvals the user has in the effective `.npmrc` of `cwd` */
  private async _readNpmrcAllowScripts(cwd: string): Promise<AllowScripts> {
    try {
      // npm prints the list as plain comma-separated text, even with `--json`
      const {stdout} = await this.exec('config', ['get', 'allow-scripts'], {cwd});
      const keys = stdout.split(/[,\n]/).map((x) => x.trim());
      return Object.fromEntries(keys.filter((x) => x && x !== 'undefined' && x !== 'null').map((key) => [key, true]));
    } catch {
      return {};
    }
  }

  /**
   * Collects the install script policies declared by the registry-installed extensions of
   * `APPIUM_HOME`, except for `excludePkg` (it is being (re)installed, so its new policy is used).
   * They are found by the `package.json` of the home (which is consistent under the install lock,
   * unlike the manifest, that is updated after the lock is released): a dependency with a registry
   * version that carries the Appium extension metadata. Each entry is narrowed to the exact versions
   * of the dependency installed for that extension (at any depth of its dependency tree), so it
   * cannot cover other versions pulled in by a later extension.
   */
  private async _readInstalledAllowScripts(
    cwd: string,
    pkgJson: Record<string, unknown>,
    excludePkg: string,
  ): Promise<AllowScripts> {
    const extensionNames = new Set<string>();
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const deps = pkgJson[field];
      for (const [name, spec] of Object.entries(deps && typeof deps === 'object' ? deps : {})) {
        // local paths, Git/tarball URLs and aliases are not registry installs
        if (typeof spec === 'string' && !/[:/]/.test(spec)) {
          extensionNames.add(name);
        }
      }
    }
    extensionNames.delete(excludePkg);
    const result: AllowScripts = {};
    for (const name of extensionNames) {
      try {
        const extDir = path.join(cwd, 'node_modules', name);
        const installed = parsePackageJsonContents(await fs.readFile(path.join(extDir, 'package.json'), 'utf8'));
        if (!installed?.appium || typeof installed.appium !== 'object') {
          continue;
        }
        const policy = Object.entries(sanitizeAllowScripts(installed?.allowScripts)).map(([key, allowed]) => ({
          key,
          allowed,
          parsed: parsePolicyKey(key),
        }));
        const wanted = new Set(policy.flatMap(({parsed}) => (parsed.kind === 'name' ? [parsed.name] : [])));
        const versions = wanted.size ? await collectInstalledVersions(cwd, extDir, wanted) : new Map();
        for (const {key, allowed, parsed} of policy) {
          if (parsed.kind === 'other') {
            // tarball/git/alias identities are matched by npm as they are
            mergeEntry(result, key, allowed);
          } else if (parsed.kind === 'name') {
            for (const version of versions.get(parsed.name) ?? []) {
              if (!parsed.versions || parsed.versions.includes(version)) {
                mergeEntry(result, `${parsed.name}@${version}`, allowed);
              }
            }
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
  private async _revokeAllowScripts(cwd: string, pkgJsonPath: string, added: AllowScripts): Promise<void> {
    if (!Object.keys(added).length) {
      return;
    }
    try {
      await removePolicyEntries(pkgJsonPath, added);
      await fs.rimraf(this._getAllowScriptsJournalPath(cwd));
    } catch (err) {
      log.warn(
        `Could not remove the install script policy added by Appium from '${pkgJsonPath}': ${(err as Error).message}. ` +
          `Please remove these 'allowScripts' entries manually: ${Object.keys(added).join(', ')}`,
      );
    }
  }

  /**
   * Removes the entries that a previous run has added and has not managed to remove (e.g. it was killed).
   * Throws if they cannot be removed, so no further change is made while an entry is still unowned.
   */
  private async _recoverAllowScripts(cwd: string): Promise<void> {
    const journalPath = this._getAllowScriptsJournalPath(cwd);
    let journal: {added?: unknown};
    try {
      journal = JSON.parse(await fs.readFile(journalPath, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      if (!(err instanceof SyntaxError)) {
        throw err;
      }
      log.warn(`Ignoring the corrupted journal '${journalPath}': ${err.message}`);
      await fs.rimraf(journalPath);
      return;
    }
    const pkgJsonPath = path.join(cwd, 'package.json');
    try {
      await removePolicyEntries(pkgJsonPath, sanitizeAllowScripts(journal?.added));
      await fs.rimraf(journalPath);
    } catch (err) {
      throw new Error(
        `Could not remove the leftover install script policy of an interrupted installation from '${pkgJsonPath}': ` +
          `${(err as Error).message}. Retry, or remove the entries listed in '${journalPath}' manually and delete that file`,
        {cause: err},
      );
    }
    log.info(`Removed the leftover install script policy of an interrupted installation from '${pkgJsonPath}'`);
  }

  private _getAllowScriptsJournalPath(cwd: string): string {
    return path.join(cwd, path.dirname(INSTALL_LOCKFILE_RELATIVE_PATH), 'allow-scripts.pending.json');
  }

  /** Runs the behavior under the "install" lock, which guards everything that modifies the project */
  private async _withInstallLock<T>(cwd: string, behavior: () => Promise<T>): Promise<T> {
    const lockFile = path.join(cwd, INSTALL_LOCKFILE_RELATIVE_PATH);
    await fs.mkdirp(path.dirname(lockFile));
    return await util.getLockFileGuard<T>(lockFile)(async () => {
      await this._recoverAllowScripts(cwd);
      return await behavior();
    });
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
 * @param conditions - Conditions to match in the package `exports`; defaults to the ones of `require()`
 * @returns Resolved module id. Package paths are typically absolute filesystem paths; built-in
 *   modules may resolve to non-absolute ids (e.g. `node:fs`, `fs`).
 * @throws `Error` if Node cannot resolve `moduleId` from `fromDirectory`
 */
export async function resolveFrom(
  fromDirectory: string,
  moduleId: string,
  conditions?: ReadonlySet<string>,
): Promise<string> {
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
    _resolveFilename: (
      id: string,
      parent: {id: string; filename: string; paths: string[]},
      isMain: boolean,
      options: {conditions?: ReadonlySet<string>},
    ) => string;
    _nodeModulePaths: (from: string) => string[];
  };
  const parent = {id: fromFile, filename: fromFile, paths: nodeModule._nodeModulePaths(resolvedFromDirectory)};
  return nodeModule._resolveFilename(moduleId, parent, false, {conditions});
}

export const npm = new NPM();

/** npm >= 12 wraps the `--json` result of `info` for an object field into a one-element array */
function unwrapSingleObject(json: unknown): unknown {
  const [only] = Array.isArray(json) && json.length === 1 ? json : [];
  return only && typeof only === 'object' && !Array.isArray(only) ? only : json;
}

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
      manifest = parsePackageJsonContents(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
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

/** Policy key that npm matches by the name and (exact) versions of a registry package */
type PolicyKey = {kind: 'name'; name: string; versions: string[] | null} | {kind: 'other'} | {kind: 'invalid'};

const PACKAGE_NAME_REGEXP = /^(?:@[^\s/@:]+\/)?[^\s/@:]+$/;

/**
 * Classifies a policy key by the grammar of npm: `name`, `name@*` and `name@<exact>||<exact>` are
 * registry matchers; tags and ranges are ignored by npm; URLs, aliases etc. are matched as they are.
 */
function parsePolicyKey(key: string): PolicyKey {
  const idx = key.indexOf('@', 1);
  const name = idx < 0 ? key : key.slice(0, idx);
  if (!PACKAGE_NAME_REGEXP.test(name)) {
    return {kind: 'other'};
  }
  const spec = idx < 0 ? '' : key.slice(idx + 1).trim();
  if (!spec || spec === '*') {
    return {kind: 'name', name, versions: null};
  }
  const versions = spec.split('||').map((part) => semver.valid(part.trim()));
  if (versions.every((v): v is string => v !== null)) {
    return {kind: 'name', name, versions};
  }
  return /[:/]/.test(spec) ? {kind: 'other'} : {kind: 'invalid'};
}

/** What a policy key decides on: the package name for registry matchers, otherwise the key itself */
function getPolicyKeyId(key: string): string {
  const parsed = parsePolicyKey(key);
  return parsed.kind === 'name' ? parsed.name : key;
}

/** Sets the entry, but never turns a deny into an allow */
function mergeEntry(target: AllowScripts, key: string, allowed: boolean): void {
  target[key] = allowed && target[key] !== false;
}

function mergePolicies(...policies: AllowScripts[]): AllowScripts {
  const result: AllowScripts = {};
  for (const policy of policies) {
    for (const [key, allowed] of Object.entries(policy)) {
      mergeEntry(result, key, allowed);
    }
  }
  return result;
}

/** Removes the entries (only if they still have the same value) from `allowScripts` of the package.json */
async function removePolicyEntries(pkgJsonPath: string, entries: AllowScripts): Promise<void> {
  if (!Object.keys(entries).length) {
    return;
  }
  let pkgJson: Record<string, unknown>;
  try {
    // npm may have updated the file in the meantime, so read it again
    pkgJson = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }
  const allowScripts = {...((pkgJson.allowScripts ?? {}) as AllowScripts)};
  for (const [key, allowed] of Object.entries(entries)) {
    if (allowScripts[key] === allowed) {
      delete allowScripts[key];
    }
  }
  if (Object.keys(allowScripts).length) {
    pkgJson.allowScripts = allowScripts;
  } else {
    delete pkgJson.allowScripts;
  }
  await writeJsonAtomic(pkgJsonPath, pkgJson);
}

/**
 * Replaces the file via a sibling temporary file, so an interruption cannot leave a truncated one.
 * A symlink is followed (the link stays), and the permissions of the existing file are kept, with
 * the temporary file private until then.
 */
async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  let target = filePath;
  let mode: number | undefined;
  try {
    target = await fs.realpath(filePath);
    mode = (await fs.stat(target)).mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  const tmpPath = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), {
      encoding: 'utf8',
      ...(mode === undefined ? {} : {mode: 0o600, flag: 'wx'}),
    });
    if (mode !== undefined) {
      await fs.chmod(tmpPath, mode);
    }
    await fs.rename(tmpPath, target);
  } catch (err) {
    await fs.rimraf(tmpPath);
    throw err;
  }
}
