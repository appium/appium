import type {DriverClass} from '@appium/types';

import {log} from '../logger.js';
import type {DriverConfig, DriverNameMap} from './driver-config.js';
import {describeEmbeddedDriver, type EmbeddedDriver} from './embedded-driver.js';

type LoadDrivers = (names: string[]) => Promise<Array<[DriverClass, string]>>;

type Activation = {
  classes: DriverNameMap;
  active: Map<string, EmbeddedDriver>;
  scopes: Map<string, string>;
  descriptions: string[];
};

/** Drivers, hooks and session matcher resolved for one server. */
export type DriverSelection = {
  classes: DriverNameMap;
  /**
   * Names passed to server hooks as `useDrivers`. With installed drivers only,
   * `[]` selects all installed drivers and an explicit list keeps the requested names.
   * If the list includes an embedded driver, hooks receive the active names after
   * resolving duplicate classes and giving embedded drivers precedence.
   */
  hookNames: string[];
  /** Sessions can match any installed driver unless an embedded entry limits them to the active selection. */
  matcher: Pick<DriverConfig, 'findMatchingDriver' | 'automationNames'>;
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
    this.assertInstalled(names);
    if (entries.length === names.length) {
      return this.resolveInstalledOnly(names, load);
    }

    const ordered = entries.map((entry) => (typeof entry === 'string' ? entry : this.addEmbeddedDriver(entry)));
    const pairs = await load(this.getPreferredDriverNames(names));
    const imported = new Map(pairs.map(([driver, name]) => [name, driver]));
    return this.buildSelection(this.activate(ordered, imported));
  }

  private assertInstalled(names: string[]): void {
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
  }

  private async resolveInstalledOnly(names: string[], load: LoadDrivers): Promise<DriverSelection> {
    const classes = new Map(await load(names.length ? names : Object.keys(this.config.installedExtensions)));
    // Preserve installed-only behavior: useDrivers filters hooks and routes, not session matching.
    return {classes, hookNames: names, matcher: this.config, print: () => this.config.print()};
  }

  private activate(ordered: (string | EmbeddedDriver)[], imported: ReadonlyMap<string, DriverClass>): Activation {
    const installed = this.config.installedExtensions;
    const classes: DriverNameMap = new Map();
    const active = new Map<string, EmbeddedDriver>();
    const descriptions: string[] = [];
    const scopes = new Map(Object.entries(this.config.automationNames));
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
    return {classes, active, scopes, descriptions};
  }

  private buildSelection({classes, active, scopes, descriptions}: Activation): DriverSelection {
    const {config} = this;
    return {
      classes,
      hookNames: [...classes.values()],
      matcher: {
        get automationNames() {
          return Object.fromEntries(scopes);
        },
        findMatchingDriver: (caps) => config.findMatchingDriver(caps, active),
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
