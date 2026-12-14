import {errors} from '@appium/base-driver';
import type {DriverClass, DriverType, StringRecord} from '@appium/types';
import type {ExtManifest, ExtName, ExtRecord} from 'appium/types/index.js';

import {DRIVER_TYPE} from '../constants.js';
import {log} from '../logger.js';
import {describeEmbeddedDriver, type EmbeddedDriver} from './embedded-driver.js';
import {ExtensionConfig} from './extension-config.js';
import {manifestValidator} from './manifest/index.js';
import type {ExtManifestProblem, Manifest} from './manifest/index.js';

export type MatchedDriver = {
  driver: DriverClass;
  version: string;
  driverName: string;
};

export type DriverNameMap = Map<DriverClass, string>;

export class DriverConfig extends ExtensionConfig<DriverType> {
  private static readonly _instances = new WeakMap<Manifest, DriverConfig>();
  private knownAutomationNames = new Set<string>();
  /** Driver classes passed directly to the programmatic Appium API. */
  private readonly embeddedDrivers = new Map<string, EmbeddedDriver>();
  private activeDriverNames?: Set<string>;

  private constructor(manifest: Manifest) {
    super(DRIVER_TYPE, manifest);
  }

  static create(manifest: Manifest): DriverConfig {
    const instance = new DriverConfig(manifest);
    if (DriverConfig.getInstance(manifest)) {
      throw new Error(
        `Manifest with APPIUM_HOME ${manifest.appiumHome} already has a DriverConfig; use DriverConfig.getInstance() to retrieve it.`,
      );
    }
    DriverConfig._instances.set(manifest, instance);
    return instance;
  }

  static getInstance(manifest: Manifest): DriverConfig | undefined {
    return DriverConfig._instances.get(manifest);
  }

  /** Creates an independent driver selection for one server without changing the CLI singleton. */
  createServerConfig(): DriverConfig {
    return new DriverConfig(this.manifest);
  }

  /** Active names to pass to hooks when a server uses embedded drivers. */
  get activeProgrammaticDriverNames(): string[] | undefined {
    return this.activeDriverNames && [...this.activeDriverNames];
  }

  /** Returns automation names for installed and embedded drivers, keyed by driver name. */
  getAutomationNames(): Record<string, string> {
    const names = Object.fromEntries(
      Object.entries(this.installedExtensions).map(([name, data]) => [name, data.automationName]),
    );
    for (const {driverName, automationName} of this.embeddedDrivers.values()) {
      this.assertSameAutomationName(
        driverName,
        Object.hasOwn(names, driverName) ? names[driverName] : undefined,
        automationName,
      );
      names[driverName] = automationName;
    }
    return names;
  }

  async validate(): Promise<ExtRecord<DriverType>> {
    this.knownAutomationNames.clear();
    return await super._validate(this.manifest.getExtensionData(DRIVER_TYPE));
  }

  /** Registers a directly supplied driver for this server only. */
  addEmbeddedDriver(value: object): EmbeddedDriver {
    const entry = describeEmbeddedDriver(value);
    const {driver, driverName, automationName} = entry;
    const automationKey = automationName.toLowerCase();
    this.assertSameAutomationName(driverName, this.installedExtensions[driverName]?.automationName, automationName);
    const existing = this.embeddedDrivers.get(automationKey);
    if (existing) {
      if (existing.driver !== driver) {
        throw new TypeError(`Multiple embedded drivers claim automationName '${automationName}'`);
      }
      const previous = new Set(existing.platformNames?.map((name) => name.toLowerCase()));
      const incoming = new Set(entry.platformNames?.map((name) => name.toLowerCase()));
      if (previous.size !== incoming.size || [...previous].some((name) => !incoming.has(name))) {
        throw new TypeError(`Conflicting platformNames for embedded driver '${automationName}'`);
      }
      return existing;
    }
    for (const [otherAutomationName, embedded] of this.embeddedDrivers) {
      if (otherAutomationName !== automationKey && embedded.driverName === driverName) {
        throw new TypeError(`Multiple embedded automation names derive the driver name '${driverName}'`);
      }
    }
    this.embeddedDrivers.set(automationKey, entry);
    return entry;
  }

  /** Applies embedded-driver precedence without changing installed-only selections. */
  getPreferredDriverNames(requestedNames: string[]): string[] {
    if (!this.embeddedDrivers.size) {
      return requestedNames;
    }
    const drivers = this.installedExtensions;
    const requested = new Set(requestedNames);
    const preferredNames = new Map<string, string>();
    for (const [driverName, {automationName}] of Object.entries(drivers)) {
      const automationKey = automationName.toLowerCase();
      if (!this.embeddedDrivers.has(automationKey) && !preferredNames.has(automationKey)) {
        preferredNames.set(automationKey, driverName);
      }
    }
    return [...requested].filter((driverName) => {
      const {automationName} = drivers[driverName];
      const embedded = this.embeddedDrivers.get(automationName.toLowerCase());
      if (embedded) {
        log.warn(
          `Skipping requested installed driver '${driverName}': embedded driver '${embedded.driverName}' ` +
            `takes precedence for automationName '${automationName}'.`,
        );
        return false;
      }
      const preferredName = preferredNames.get(automationName.toLowerCase());
      if (preferredName !== undefined && !requested.has(preferredName)) {
        throw new TypeError(
          `Requested driver '${driverName}' is shadowed by unselected driver '${preferredName}' ` +
            `for automationName '${automationName}'`,
        );
      }
      return preferredName === driverName;
    });
  }

  /** Restricts session matching to successfully loaded drivers on an embedded server. */
  setActiveDrivers(activeDrivers: DriverNameMap): void {
    this.activeDriverNames = this.embeddedDrivers.size ? new Set(activeDrivers.values()) : undefined;
  }

  /** Lists this server's selected drivers, or the installed drivers for a CLI startup. */
  printServerDrivers(): void {
    if (!this.activeDriverNames) {
      super.print();
      return;
    }
    const embeddedByName = new Map([...this.embeddedDrivers.values()].map((entry) => [entry.driverName, entry]));
    const installed = this.installedExtensions;
    log.info('Active drivers:');
    for (const name of this.activeDriverNames) {
      const embedded = embeddedByName.get(name);
      const description = embedded
        ? `${name} (embedded, automationName '${embedded.automationName}')`
        : this.extensionDesc(name, installed[name]);
      log.info(`  - ${description}`);
    }
  }

  public override extensionDesc(
    driverName: ExtName<DriverType>,
    {version, automationName}: ExtManifest<DriverType>,
  ): string {
    return `${String(driverName)}@${version} (automationName '${automationName}')`;
  }

  async findMatchingDriver<C extends StringRecord>({automationName, platformName}: C): Promise<MatchedDriver> {
    if (typeof platformName !== 'string') {
      throw new Error('You must include a platformName capability');
    }

    if (typeof automationName !== 'string') {
      throw new Error('You must include an automationName capability');
    }

    log.info(
      `Attempting to find matching driver for automationName ` +
        `'${automationName}' and platformName '${platformName}'`,
    );

    const embedded = this.embeddedDrivers.get(automationName.toLowerCase());
    if (embedded && (!this.activeDriverNames || this.activeDriverNames.has(embedded.driverName))) {
      if (
        embedded.platformNames &&
        !embedded.platformNames.some((name) => name.toLowerCase() === platformName.toLowerCase())
      ) {
        throw new errors.SessionNotCreatedError(
          `Driver '${embedded.driverName}' supports automationName '${automationName}', ` +
            `but not platformName '${platformName}'. Supported platformNames are: ${JSON.stringify(embedded.platformNames)}`,
        );
      }
      log.info(`Using directly supplied '${embedded.driver.name}' driver for automationName '${automationName}'`);
      return {driver: embedded.driver, version: '', driverName: embedded.driverName};
    }

    try {
      const {driverName, mainClass, version} = this._getDriverBySupport(automationName, platformName);
      log.info(`The '${driverName}' driver was installed and matched caps.`);
      log.info(`Will require it at ${this.getInstallPath(driverName)}`);
      const driver = await this.requireAsync(driverName as ExtName<DriverType>);
      if (!driver) {
        throw new Error(
          `Driver '${driverName}' did not export a class with name '${mainClass}'. Contact the author of the driver!`,
        );
      }
      return {driver, version, driverName};
    } catch (err: any) {
      const msg =
        `Could not find a driver for automationName ` +
        `'${automationName}' and platformName '${platformName}'. ` +
        `Have you installed a driver that supports those ` +
        `capabilities? Run 'appium driver list --installed' to see. ` +
        `(Lower-level error: ${err.message})`;
      throw new errors.SessionNotCreatedError(msg, err);
    }
  }

  protected override getConfigProblems(extManifest: ExtManifest<DriverType>, extName: string): ExtManifestProblem[] {
    void extName;
    const problems = manifestValidator.getDriverManifestProblems(extManifest);
    // `?.`, not destructuring: a corrupted entry may be null/non-object (already reported above).
    const automationName = (extManifest as unknown as Record<string, unknown> | null | undefined)?.automationName;

    // Only track actual strings — `undefined` would make every automationName-less entry a "duplicate".
    if (typeof automationName === 'string') {
      if (this.knownAutomationNames.has(automationName)) {
        problems.push({
          err: 'Multiple drivers claim support for the same automationName',
          val: automationName,
        });
      }
      this.knownAutomationNames.add(automationName);
    }

    return problems;
  }

  private _getDriverBySupport(
    matchAutomationName: string,
    matchPlatformName: string,
  ): ExtManifest<DriverType> & {driverName: string} {
    const drivers = this.installedExtensions;
    for (const [driverName, driverData] of Object.entries(drivers)) {
      if (this.activeDriverNames && !this.activeDriverNames.has(driverName)) {
        continue;
      }
      const {automationName, platformNames} = driverData;
      const aNameMatches = automationName.toLowerCase() === matchAutomationName.toLowerCase();
      const pNameMatches = platformNames.map((p) => p.toLowerCase()).includes(matchPlatformName.toLowerCase());

      if (aNameMatches && pNameMatches) {
        return {driverName, ...driverData};
      }

      if (aNameMatches) {
        throw new Error(
          `Driver '${driverName}' supports automationName ` +
            `'${automationName}', but Appium could not find ` +
            `support for platformName '${matchPlatformName}'. Supported ` +
            `platformNames are: ` +
            JSON.stringify(platformNames),
        );
      }
    }

    throw new Error(`Could not find installed driver to support given caps`);
  }

  private assertSameAutomationName(driverName: string, existing: string | undefined, incoming: string): void {
    if (existing !== undefined && existing.toLowerCase() !== incoming.toLowerCase()) {
      throw new TypeError(
        `An embedded driver and an installed driver both use the name '${driverName}' for different automation names`,
      );
    }
  }
}
