import {errors} from '@appium/base-driver';
import type {DriverClass, StringRecord} from '@appium/types';

import {log} from '../logger.js';
import type {DriverConfig, DriverNameMap, MatchedDriver} from './driver-config.js';
import {describeEmbeddedDriver, type EmbeddedDriver} from './embedded-driver.js';

type LoadDrivers = (names: string[]) => Promise<Array<[DriverClass, string]>>;
export type DriverSelection = {
  classes: DriverNameMap;
  hookNames: string[];
  matcher: Pick<DriverConfig, 'findMatchingDriver' | 'getAutomationNames'>;
  print(): void;
};

/** Resolve one server's extension inputs without mutating the shared manifest registry. */
export async function resolveDriverSelection(
  config: DriverConfig,
  entries: readonly (string | object)[],
  load: LoadDrivers,
): Promise<DriverSelection> {
  return new SelectionBuilder(config).resolve(entries, load);
}

class SelectionBuilder {
  private readonly embeddedDrivers = new Map<string, EmbeddedDriver>();

  constructor(private readonly config: DriverConfig) {}

  /** Load installed classes only after resolving all collisions with imported drivers. */
  async resolve(entries: readonly (string | object)[], load: LoadDrivers): Promise<DriverSelection> {
    const names = entries.filter((entry) => typeof entry === 'string');
    const installed = this.config.installedExtensions;
    for (const name of names) {
      if (!Object.hasOwn(installed, name)) {
        const available = Object.keys(installed);
        const suffix = !available.length
          ? `You don't have any drivers installed yet.`
          : `Only the following ${available.length === 1 ? 'driver is' : 'drivers are'} available: ${available.join(', ')}`;
        throw new Error(`Could not load the driver '${name}' because it is not installed. ${suffix}`);
      }
    }
    if (entries.length === names.length) {
      const classes = new Map(await load(names.length ? names : Object.keys(installed)));
      return {classes, hookNames: names, matcher: this.config, print: () => this.config.print()};
    }

    const ordered = entries.map((entry): string | EmbeddedDriver =>
      typeof entry === 'string' ? entry : this.addEmbeddedDriver(entry),
    );
    const imported = new Map((await load(this.getPreferredDriverNames(names))).map(([driver, name]) => [name, driver]));
    const classes: DriverNameMap = new Map();
    const active = new Map<string, EmbeddedDriver>();
    const descriptions: string[] = [];
    const scopes = new Map(Object.entries(this.config.getAutomationNames()));
    for (const entry of ordered) {
      const name = typeof entry === 'string' ? entry : entry.driverName;
      const driver = typeof entry === 'string' ? imported.get(name) : entry.driver;
      if (!driver) {
        continue;
      }
      const existingName = classes.get(driver);
      if (existingName !== undefined && existingName !== name) {
        throw new TypeError(
          `Driver class '${driver.name}' cannot be activated as both '${existingName}' and '${name}'`,
        );
      }
      if (existingName !== undefined) {
        continue;
      }
      const metadata = typeof entry === 'string' ? installed[name] : entry;
      const {automationName, platformNames, version} = metadata;
      classes.set(driver, name);
      scopes.set(name, automationName);
      active.set(automationName.toLowerCase(), {
        driver,
        driverName: name,
        automationName,
        platformNames: [...platformNames],
        version,
      });
      descriptions.push(
        typeof entry === 'string'
          ? this.config.extensionDesc(name, installed[name])
          : `${name} (embedded, automationName '${automationName}')`,
      );
    }
    return {
      classes,
      hookNames: [...classes.values()],
      matcher: {
        getAutomationNames: () => Object.fromEntries(scopes),
        findMatchingDriver: async (caps) => matchSelectedDriver(active, caps),
      },
      print() {
        log.info('Active drivers:');
        for (const description of descriptions) {
          log.info(`  - ${description}`);
        }
      },
    };
  }

  private addEmbeddedDriver(value: object): EmbeddedDriver {
    const entry = describeEmbeddedDriver(value);
    const {driver, driverName, automationName} = entry;
    const automationKey = automationName.toLowerCase();
    const existingName = this.config.installedExtensions[driverName]?.automationName;
    if (existingName !== undefined && existingName.toLowerCase() !== automationKey) {
      throw new TypeError(
        `An embedded driver and an installed driver both use the name '${driverName}' for different automation names`,
      );
    }
    const existing = this.embeddedDrivers.get(automationKey);
    if (existing) {
      if (existing.driver !== driver || existing.driverName !== driverName) {
        throw new TypeError(`Multiple embedded drivers claim automationName '${automationName}'`);
      }
      const previous = new Set(existing.platformNames.map((name) => name.toLowerCase()));
      const incoming = new Set(entry.platformNames.map((name) => name.toLowerCase()));
      if (previous.size !== incoming.size || [...previous].some((name) => !incoming.has(name))) {
        throw new TypeError(`Conflicting platformNames for embedded driver '${automationName}'`);
      }
      return existing;
    }
    for (const embedded of this.embeddedDrivers.values()) {
      if (embedded.driverName === driverName) {
        throw new TypeError(`Multiple embedded drivers claim driverName '${driverName}'`);
      }
    }
    this.embeddedDrivers.set(automationKey, entry);
    return entry;
  }

  private getPreferredDriverNames(requestedNames: string[]): string[] {
    const drivers = this.config.installedExtensions;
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
}

function matchSelectedDriver(
  active: ReadonlyMap<string, EmbeddedDriver>,
  {automationName, platformName}: StringRecord,
): MatchedDriver {
  if (typeof platformName !== 'string') {
    throw new Error('You must include a platformName capability');
  }
  if (typeof automationName !== 'string') {
    throw new Error('You must include an automationName capability');
  }
  const selected = active.get(automationName.toLowerCase());
  if (!selected) {
    throw new errors.SessionNotCreatedError(
      `Could not find a driver for automationName '${automationName}' and platformName '${platformName}' among this server's active drivers`,
    );
  }
  const {driver, driverName, platformNames, version} = selected;
  if (!platformNames.some((name) => name.toLowerCase() === platformName.toLowerCase())) {
    throw new errors.SessionNotCreatedError(
      `Driver '${driverName}' supports automationName '${automationName}', ` +
        `but not platformName '${platformName}'. Supported platformNames are: ${JSON.stringify(platformNames)}`,
    );
  }
  return {driver, driverName, version};
}
