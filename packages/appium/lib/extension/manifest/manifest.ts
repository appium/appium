import path from 'node:path';

import {fs, util} from '@appium/support';
import type {DriverType, ExtensionType, PluginType} from '@appium/types';
import type {ExtManifest, ExtPackageJson, ExtRecord, InternalMetadata, ManifestData} from 'appium/types/index.js';
import {asyncmap} from 'asyncbox';
import * as YAML from 'yaml';

import {CURRENT_SCHEMA_REV, DRIVER_TYPE, PLUGIN_TYPE} from '../../constants.js';
import {log} from '../../logger.js';
import {
  hasAppiumDependency as checkHasAppiumDependency,
  packageDidChange,
  resolveManifestPath,
} from '../../utils/index.js';
import {INSTALL_TYPE_DEV, INSTALL_TYPE_NPM} from './install-types.js';
import {migrate} from './migrations.js';
import {findDeclaredPackageJsons} from './search-root.js';
import {manifestValidator} from './validator.js';

const MAX_CONCURRENT_FS_TASKS = 10;

const CONFIG_DATA_DRIVER_KEY = `${DRIVER_TYPE}s` as const;
const CONFIG_DATA_PLUGIN_KEY = `${PLUGIN_TYPE}s` as const;

/** The manifest key and the entry of an extension that another one replaces. */
export type ReplacedExtension = [extName: string, extManifest: ExtManifest<ExtensionType>];

const INITIAL_MANIFEST_DATA: Readonly<ManifestData> = Object.freeze({
  [CONFIG_DATA_DRIVER_KEY]: Object.freeze({}),
  [CONFIG_DATA_PLUGIN_KEY]: Object.freeze({}),
  schemaRev: CURRENT_SCHEMA_REV,
}) as Readonly<ManifestData>;

/**
 * Handles reading & writing of extension config files.
 *
 * Only one instance of this class exists per `APPIUM_HOME` and extension search root.
 */
export class Manifest {
  /**
   * Returns the memoized manifest for an `APPIUM_HOME` directory and an optional extension search root.
   *
   * @param appiumHome - `APPIUM_HOME` path
   * @param extSearchRoot - Absolute path to a project whose dependencies are searched for more extensions
   */
  static getInstance = util.memoize(
    (appiumHome: string, extSearchRoot?: string): Manifest => new Manifest(appiumHome, extSearchRoot),
    (appiumHome, extSearchRoot) => JSON.stringify([appiumHome, extSearchRoot]),
  );

  /** The content of the manifest file. */
  #data!: ManifestData;
  /** `#data` itself or, with an extension search root, a copy which also has the extensions found there. */
  #visibleData!: ManifestData;
  readonly #appiumHome: string;
  readonly #extSearchRoot: string | undefined;
  #extSearchRootError: Error | undefined;
  #extSearchRootWarning: string | undefined;
  /** Maps each extension from the search root to the ones that it replaces. */
  readonly #replacedExtensions = new WeakMap<ExtManifest<ExtensionType>, ReplacedExtension[]>();
  #manifestPath: string | undefined = undefined;
  #writing: Promise<boolean> | undefined;
  #reading: Promise<void> | undefined;

  private constructor(appiumHome: string, extSearchRoot?: string) {
    this.#appiumHome = appiumHome;
    this.#extSearchRoot = extSearchRoot;
    this.#setData(structuredClone(INITIAL_MANIFEST_DATA) as ManifestData);
  }

  /** `APPIUM_HOME` directory this manifest is tied to. */
  get appiumHome(): string {
    return this.#appiumHome;
  }

  /**
   * Absolute path to the extension manifest file after {@link Manifest.read} or {@link Manifest.write} has resolved it.
   * Before that, this is `undefined`.
   */
  get manifestPath(): string | undefined {
    return this.#manifestPath;
  }

  /** Absolute path to the project whose dependencies are searched for more extensions. */
  get extSearchRoot(): string | undefined {
    return this.#extSearchRoot;
  }

  /**
   * Why the extension search root could not be read, if it could not.
   * {@link Manifest.read} does not throw it, so that callers can report invalid arguments first.
   */
  get extSearchRootError(): Error | undefined {
    return this.#extSearchRootError;
  }

  /** Names the declared dependencies of the extension search root which are not installed, if there are any. */
  get extSearchRootWarning(): string | undefined {
    return this.#extSearchRootWarning;
  }

  /** Schema revision of the in-memory manifest data (from YAML `schemaRev`). */
  get schemaRev(): number {
    return this.#data.schemaRev;
  }

  /**
   * Returns the live installed-extension map for drivers or plugins (same object as stored in memory).
   * Mutations affect the manifest until replaced by a new object (e.g. via `read()`); `setExtension` / `deleteExtension` update this record.
   *
   * @param extType - `"driver"` or `"plugin"`
   */
  getExtensionData<ExtType extends ExtensionType>(extType: ExtType): ExtRecord<ExtType> {
    return getRecord(this.#visibleData, extType);
  }

  /**
   * Whether an extension was found through the extension search root, so it is not in the manifest file.
   *
   * @param extType - `"driver"` or `"plugin"`
   * @param extName - Manifest key for the extension
   */
  isFromExtSearchRoot(extType: ExtensionType, extName: string): boolean {
    return this.#replacedExtensions.has(getRecord(this.#visibleData, extType)[extName]);
  }

  /**
   * Returns the extensions which are not used because the given one from the extension search root replaces them.
   *
   * @param extType - `"driver"` or `"plugin"`
   * @param extName - Manifest key for the extension
   */
  getReplacedExtensions(extType: ExtensionType, extName: string): ReplacedExtension[] {
    return this.#replacedExtensions.get(getRecord(this.#visibleData, extType)[extName]) ?? [];
  }

  /**
   * Whether a driver with the given manifest key is present.
   *
   * @param name - Driver name as stored under `drivers` in the manifest
   */
  hasDriver(name: string): boolean {
    return Boolean(this.#visibleData.drivers[name]);
  }

  /**
   * Whether a plugin with the given manifest key is present.
   *
   * @param name - Plugin name as stored under `plugins` in the manifest
   */
  hasPlugin(name: string): boolean {
    return Boolean(this.#visibleData.plugins[name]);
  }

  /**
   * Loads manifest YAML from disk into memory, runs migration when needed, may sync with installed packages, and writes back if required.
   * Concurrent calls while a read is in flight share the same in-flight work.
   *
   * @returns The parsed in-memory manifest data
   */
  async read(): Promise<ManifestData> {
    if (this.#reading) {
      await this.#reading;
      return this.#data;
    }

    this.#reading = (async () => {
      let data: ManifestData;
      let shouldWrite = false;
      const manifestPathResolved = await this.#setManifestPath();
      try {
        const yaml = await fs.readFile(manifestPathResolved, 'utf8');
        data = YAML.parse(yaml) as ManifestData;
      } catch (err: any) {
        if (err.code === 'ENOENT') {
          data = structuredClone(INITIAL_MANIFEST_DATA) as ManifestData;
          shouldWrite = true;
        } else {
          throw new Error(
            `Appium had trouble loading the extension installation ` +
              `cache file (${manifestPathResolved}). It may be invalid YAML. Specific error: ${err.message}`,
            {cause: err},
          );
        }
      }

      if (!shouldWrite) {
        const {valid, errors} = manifestValidator.validateManifestEnvelope(data);
        if (!valid) {
          log.warn(
            `Appium had trouble validating the extension installation cache file (${manifestPathResolved}); ` +
              `it will be reset. Specific error(s): ${manifestValidator.describeValidationErrors(errors)}`,
          );
          data = structuredClone(INITIAL_MANIFEST_DATA) as ManifestData;
          shouldWrite = true;
        }
      }

      this.#setData(data);

      if (!shouldWrite && (data.schemaRev ?? 0) < CURRENT_SCHEMA_REV) {
        shouldWrite = await migrate(this);
      }

      const hasAppiumDependency = await checkHasAppiumDependency(this.appiumHome);

      if (shouldWrite || (hasAppiumDependency && (await packageDidChange(this.appiumHome)))) {
        shouldWrite = (await this.syncWithInstalledExtensions(hasAppiumDependency)) || shouldWrite;
      }

      if (shouldWrite) {
        await this.write();
      }

      if (this.#extSearchRoot !== undefined) {
        await this.#addExtensionsFromSearchRoot(this.#extSearchRoot);
      }
    })();

    try {
      await this.#reading;
      return this.#data;
    } finally {
      this.#reading = undefined;
    }
  }

  /**
   * Serializes the current in-memory manifest to the resolved manifest path.
   * Concurrent calls while a write is in flight share the same in-flight work.
   *
   * @returns `true` when the file was written successfully
   */
  async write(): Promise<boolean> {
    if (this.#writing) {
      return this.#writing;
    }
    this.#writing = (async () => {
      const manifestPathResolved = await this.#setManifestPath();
      try {
        await fs.mkdirp(path.dirname(manifestPathResolved));
      } catch (err: any) {
        throw new Error(
          `Appium could not create the directory for the manifest file: ${path.dirname(
            manifestPathResolved,
          )}. Original error: ${err.message}`,
          {cause: err},
        );
      }
      try {
        await fs.writeFile(manifestPathResolved, YAML.stringify(this.#data), 'utf8');
        return true;
      } catch (err: any) {
        throw new Error(
          `Appium could not write to manifest at ${manifestPathResolved} using APPIUM_HOME ${this.#appiumHome}. Please ensure it is writable. Original error: ${err.message}`,
          {cause: err},
        );
      }
    })();
    try {
      return await this.#writing;
    } finally {
      this.#writing = undefined;
    }
  }

  /**
   * Scans `APPIUM_HOME` (root and `node_modules`) for Appium extension packages and merges them into the manifest.
   *
   * @param hasAppiumDependency - When true and the root `package.json` depends on Appium, matching extensions use the `"dev"` install type
   * @returns `true` if any extension entries changed, `false` otherwise
   */
  async syncWithInstalledExtensions(hasAppiumDependency = false): Promise<boolean> {
    let didChange = false;

    const onMatch = async (filepath: string, devType = false): Promise<void> => {
      try {
        const pkg = JSON.parse(await fs.readFile(filepath, 'utf8')) as unknown;
        if (isExtension(pkg)) {
          const installType = devType && hasAppiumDependency ? INSTALL_TYPE_DEV : INSTALL_TYPE_NPM;
          const changed = this.addExtensionFromPackage(pkg, filepath, installType);
          didChange = didChange || changed;
        }
      } catch {
        // ignore invalid package.json
      }
    };

    const queue: Promise<void>[] = [onMatch(path.join(this.#appiumHome, 'package.json'), true)];

    const filepaths = await findNodeModulesPackageJsons(path.join(this.#appiumHome, 'node_modules'));
    for (const filepath of filepaths) {
      queue.push(onMatch(filepath));
    }

    await Promise.all(queue);

    return didChange;
  }

  /**
   * Builds manifest metadata from a `package.json` and registers it if it is a driver or plugin and the entry changed.
   *
   * @param pkgJson - Parsed extension `package.json`
   * @param pkgPath - Path to that `package.json` (install path is derived from its directory)
   * @param installType - How the package was discovered (`npm` vs `dev`)
   * @returns `true` if the manifest was updated, `false` if unchanged or already matched
   * @throws TypeError if the package is not a valid driver or plugin extension
   */
  addExtensionFromPackage(
    pkgJson: ExtPackageJson<ExtensionType>,
    pkgPath: string,
    installType: typeof INSTALL_TYPE_NPM | typeof INSTALL_TYPE_DEV = INSTALL_TYPE_NPM,
  ): boolean {
    const {extType, extName, extData} = toManifestEntry(pkgJson, pkgPath, installType);
    if (util.isEqual(extData, getRecord(this.#data, extType)[extName])) {
      return false;
    }
    this.setExtension(extType, extName, extData);
    return true;
  }

  /**
   * Stores a deep-cloned copy of extension metadata under the given type and name.
   *
   * @param extType - `"driver"` or `"plugin"`
   * @param extName - Manifest key for the extension
   * @param extData - Full extension entry to persist in memory
   * @returns The cloned data now held in the manifest
   */
  setExtension<ExtType extends ExtensionType>(
    extType: ExtType,
    extName: string,
    extData: ExtManifest<ExtType>,
  ): ExtManifest<ExtType> {
    const data = structuredClone(extData) as ExtManifest<ExtType>;
    for (const target of [this.#data, this.#visibleData]) {
      getRecord(target, extType)[extName] = data;
    }
    return data;
  }

  /**
   * Updates the in-memory manifest schema revision (typically during migration).
   *
   * @param rev - New `schemaRev` value
   */
  setSchemaRev(rev: number): void {
    this.#data.schemaRev = rev;
  }

  /**
   * Removes an extension entry from the manifest data in memory (does not write to disk by itself).
   *
   * @param extType - `"driver"` or `"plugin"`
   * @param extName - Manifest key to remove
   */
  deleteExtension(extType: ExtensionType, extName: string): void {
    for (const target of [this.#data, this.#visibleData]) {
      delete getRecord(target, extType)[extName];
    }
  }

  #setData(data: ManifestData): void {
    this.#data = data;
    this.#visibleData = data;
  }

  /**
   * Later packages override earlier ones with the same name. All of them override extensions from `APPIUM_HOME`, where
   * the same `automationName` counts too, because only one driver can serve it.
   */
  async #addExtensionsFromSearchRoot(extSearchRoot: string): Promise<void> {
    this.#extSearchRootError = undefined;
    this.#extSearchRootWarning = undefined;
    let pkgJsonPaths: string[];
    let missingNames: string[];
    try {
      ({pkgJsonPaths, missingNames} = await findDeclaredPackageJsons(extSearchRoot, MAX_CONCURRENT_FS_TASKS));
    } catch (err: any) {
      this.#extSearchRootError = new Error(
        `Could not read the package.json of the extension search root '${extSearchRoot}'. Original error: ${err.message}`,
        {cause: err},
      );
      return;
    }
    if (missingNames.length) {
      this.#extSearchRootWarning =
        `These dependencies of ${extSearchRoot} are not installed in any 'node_modules' folder, ` +
        `so extensions among them are not available: ${missingNames.join(', ')}`;
    }

    const entries = await asyncmap(
      pkgJsonPaths,
      async (pkgJsonPath) => {
        try {
          const pkg = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8')) as ExtPackageJson<ExtensionType>;
          return isExtension(pkg) ? toManifestEntry(pkg, pkgJsonPath, INSTALL_TYPE_NPM) : undefined;
        } catch (err: any) {
          log.debug(`Skipping the package at ${pkgJsonPath}: ${err.message}`);
        }
      },
      {concurrency: MAX_CONCURRENT_FS_TASKS},
    );

    const visibleData = {...this.#data, drivers: {...this.#data.drivers}, plugins: {...this.#data.plugins}};
    for (const entry of entries) {
      if (!entry) {
        continue;
      }
      const {extType, extName, extData} = entry;
      const record = getRecord(visibleData, extType);
      const replaced: ReplacedExtension[] = [];
      for (const [existingName, existing] of Object.entries(record)) {
        const isFromAppiumHome = !this.#replacedExtensions.has(existing);
        if (existingName !== extName && !(isFromAppiumHome && haveSameAutomationName(existing, extData))) {
          continue;
        }
        if (util.isPlainObject(existing) && !(await isSameInstallPath(existing, extData))) {
          replaced.push([existingName, existing]);
        }
        replaced.push(...(this.#replacedExtensions.get(existing) ?? []));
        if (existingName !== extName) {
          delete record[existingName];
        }
      }
      this.#replacedExtensions.set(extData, replaced);
      record[extName] = extData;
    }
    this.#visibleData = visibleData;
  }

  async #setManifestPath(): Promise<string> {
    if (!this.#manifestPath) {
      const resolved = await resolveManifestPath(this.#appiumHome);
      this.#manifestPath = resolved;

      if (path.relative(this.#appiumHome, resolved).startsWith('.')) {
        throw new Error(
          `Mismatch between location of APPIUM_HOME and manifest file. APPIUM_HOME: ${this.appiumHome}, manifest file: ${resolved}`,
        );
      }
    }

    return this.#manifestPath;
  }
}

/**
 * Finds `package.json` paths for packages directly under `node_modules` (and one level deeper for
 * scoped `@foo/bar` packages). Unlike `fs.glob`, this follows symlinks, which is how `npm install
 * <local-path>` (and `npm link`) install packages.
 */
async function findNodeModulesPackageJsons(nodeModulesDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(nodeModulesDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const pkgJsonPathsByEntry = await asyncmap(
    entries.filter((entry) => !entry.startsWith('.')),
    async (entry): Promise<string[]> => {
      const entryPath = path.join(nodeModulesDir, entry);
      if (!entry.startsWith('@')) {
        const pkgJsonPath = path.join(entryPath, 'package.json');
        return (await fs.exists(pkgJsonPath)) ? [pkgJsonPath] : [];
      }

      let scopedEntries: string[];
      try {
        scopedEntries = await fs.readdir(entryPath);
      } catch {
        return [];
      }
      const scopedPkgJsonPaths = await asyncmap(
        scopedEntries.filter((scopedEntry) => !scopedEntry.startsWith('.')),
        async (scopedEntry) => {
          const pkgJsonPath = path.join(entryPath, scopedEntry, 'package.json');
          return (await fs.exists(pkgJsonPath)) ? pkgJsonPath : null;
        },
        {concurrency: MAX_CONCURRENT_FS_TASKS},
      );
      return scopedPkgJsonPaths.filter((pkgJsonPath) => pkgJsonPath !== null);
    },
    {concurrency: MAX_CONCURRENT_FS_TASKS},
  );
  return pkgJsonPathsByEntry.flat();
}

function getRecord<ExtType extends ExtensionType>(data: ManifestData, extType: ExtType): ExtRecord<ExtType> {
  return (extType === DRIVER_TYPE ? data.drivers : data.plugins) as ExtRecord<ExtType>;
}

async function isSameInstallPath(
  {installPath: path1}: ExtManifest<ExtensionType>,
  {installPath: path2}: ExtManifest<ExtensionType>,
): Promise<boolean> {
  return Boolean(path1 && path2 && (await util.isSameDestination(path1, path2)));
}

/** Ignores case, like the search for a driver that matches the capabilities of a session. */
function haveSameAutomationName(...exts: [ExtManifest<ExtensionType>, ExtManifest<ExtensionType>]): boolean {
  const [name1, name2] = exts.map((ext) => (ext as Partial<ExtManifest<DriverType>> | null)?.automationName);
  return typeof name1 === 'string' && typeof name2 === 'string' && name1.toLowerCase() === name2.toLowerCase();
}

function toManifestEntry(
  pkgJson: ExtPackageJson<ExtensionType>,
  pkgPath: string,
  installType: typeof INSTALL_TYPE_NPM | typeof INSTALL_TYPE_DEV,
): {extType: ExtensionType; extName: string; extData: ExtManifest<ExtensionType>} {
  const extensionPath = path.dirname(pkgPath);

  const internal: InternalMetadata = {
    pkgName: pkgJson.name,
    version: pkgJson.version,
    appiumVersion: pkgJson.peerDependencies?.appium,
    installType,
    installSpec: `${pkgJson.name}@${pkgJson.version}`,
    installPath: extensionPath,
  };

  if (isDriver(pkgJson)) {
    const {driverName, ...appiumDriverMeta} = pkgJson.appium;
    return {extType: DRIVER_TYPE, extName: driverName, extData: {...appiumDriverMeta, ...internal}};
  }
  if (isPlugin(pkgJson)) {
    const {pluginName, ...appiumPluginMeta} = pkgJson.appium;
    return {extType: PLUGIN_TYPE, extName: pluginName, extData: {...appiumPluginMeta, ...internal}};
  }
  throw new TypeError(
    `The extension in ${extensionPath} is neither a valid ${DRIVER_TYPE} nor a valid ${PLUGIN_TYPE}.`,
  );
}

function isExtension(value: unknown): value is ExtPackageJson<ExtensionType> {
  return (
    util.isPlainObject(value) &&
    util.isPlainObject((value as {appium?: unknown}).appium) &&
    typeof (value as {name?: unknown}).name === 'string' &&
    typeof (value as {version?: unknown}).version === 'string'
  );
}

function isDriver(value: unknown): value is ExtPackageJson<DriverType> {
  return (
    isExtension(value) &&
    'driverName' in value.appium &&
    typeof (value.appium as {driverName?: unknown}).driverName === 'string'
  );
}

function isPlugin(value: unknown): value is ExtPackageJson<PluginType> {
  return (
    isExtension(value) &&
    'pluginName' in value.appium &&
    typeof (value.appium as {pluginName?: unknown}).pluginName === 'string'
  );
}
