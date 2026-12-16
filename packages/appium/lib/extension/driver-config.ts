import {errors} from '@appium/base-driver';
import type {DriverClass, DriverType, StringRecord} from '@appium/types';
import type {ExtManifest, ExtName, ExtRecord} from 'appium/types/index.js';

import {DRIVER_TYPE} from '../constants.js';
import {log} from '../logger.js';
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

  /** Maps installed driver names to automation names for security scopes. */
  getAutomationNames(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.installedExtensions).map(([name, data]) => [name, data.automationName]),
    );
  }

  async validate(): Promise<ExtRecord<DriverType>> {
    this.knownAutomationNames.clear();
    return await super._validate(this.manifest.getExtensionData(DRIVER_TYPE));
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
}
