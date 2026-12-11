import {util} from '@appium/support';
import type {AppiumLogger, ExternalDriver} from '@appium/types';

import {log as logger} from './logger.js';
import {kebabCase} from './utils/index.js';

/** What these functions need from the umbrella driver (`AppiumDriver`), which provides it. */
export interface InsecureFeaturesHost {
  readonly args: {relaxedSecurityEnabled?: boolean; allowInsecure?: string[]; denyInsecure?: string[]};
  readonly log: Pick<AppiumLogger, 'info' | 'warn'>;
  readonly driverConfig?: {
    installedExtensions?: Record<string, {automationName?: string}>;
    getAutomationNames?(): Record<string, string>;
  };
  relaxedSecurityEnabled: boolean;
  allowInsecure: string[];
  denyInsecure: string[];
}

const ALL_DRIVERS_MATCH = '*';
const FEATURE_NAME_SEPARATOR = ':';

/**
 * Configures insecure features according to the values in `args.relaxedSecurityEnabled`,
 * `args.allowInsecure`, and `args.denyInsecure`, and informs the user about any
 * globally-applied features.
 * Uses `logger` instead of `this.log` to reduce user confusion.
 */
export function configureGlobalFeatures(this: InsecureFeaturesHost) {
  if (this.args.relaxedSecurityEnabled) {
    logger.info(
      `Enabling relaxed security. All insecure features will be ` +
        `enabled unless explicitly disabled by --deny-insecure`,
    );
    this.relaxedSecurityEnabled = true;
  } else if (!util.isEmpty(this.args.allowInsecure)) {
    this.allowInsecure = validateFeatures(this.args.allowInsecure);
    const globalAllowedFeatures = filterInsecureFeatures(this.allowInsecure);
    if (!util.isEmpty(globalAllowedFeatures)) {
      logger.info('Explicitly enabling insecure features:');
      globalAllowedFeatures.forEach((a) => logger.info(`    ${a}`));
    }
  }
  if (util.isEmpty(this.args.denyInsecure)) {
    return;
  }
  this.denyInsecure = validateFeatures(this.args.denyInsecure);
  const globalDeniedFeatures = filterInsecureFeatures(this.denyInsecure);
  if (util.isEmpty(globalDeniedFeatures)) {
    return;
  }
  logger.info('Explicitly disabling insecure features:');
  globalDeniedFeatures.forEach((a) => logger.info(`    ${a}`));
}

/**
 * If anything in the umbrella driver's insecure feature configuration applies to this driver,
 * assign it to the driver instance
 *
 * @param driver - Driver instance receiving the security configuration.
 * @param driverName - Active driver name used to look up its automationName;
 * not itself an insecure-feature scope.
 */
export function configureDriverFeatures(this: InsecureFeaturesHost, driver: ExternalDriver, driverName: string) {
  // the docs tell users to scope a feature with the driver's automationName, which is also what
  // the driver itself compares against in `isFeatureEnabled`
  const automationNames =
    this.driverConfig?.getAutomationNames?.() ??
    Object.fromEntries(
      Object.entries(this.driverConfig?.installedExtensions ?? {}).map(([name, {automationName}]) => [
        name,
        automationName,
      ]),
    );
  const automationName = Object.hasOwn(automationNames, driverName) ? automationNames[driverName] : undefined;
  const knownAutomationNames = new Set(
    Object.values(automationNames)
      .map((automationName) => automationName?.toLowerCase())
      .filter(Boolean),
  );
  if (automationName) {
    for (const option of ['allowInsecure', 'denyInsecure'] as const) {
      const flag = `--${kebabCase(option)}`;
      for (const feature of this[option]) {
        const prefix = feature.substring(0, feature.indexOf(FEATURE_NAME_SEPARATOR)).toLowerCase();
        if (prefix === driverName.toLowerCase() && !knownAutomationNames.has(prefix)) {
          this.log.warn(
            `Ignoring ${flag} entry '${feature}': '${driverName}' is an install name. ` +
              `Use the automationName '${automationName}' as the prefix instead.`,
          );
        }
      }
    }
  }
  if (this.relaxedSecurityEnabled) {
    this.log.info(
      `Enabling relaxed security for this session as per the server configuration. ` +
        `All insecure features will be enabled unless explicitly disabled by --deny-insecure`,
    );
    driver.relaxedSecurityEnabled = true;
  }
  const allowedDriverFeatures = filterInsecureFeatures(this.allowInsecure, automationName);
  if (!util.isEmpty(allowedDriverFeatures)) {
    this.log.info('Explicitly enabling insecure features for this session ' + 'as per the server configuration:');
    allowedDriverFeatures.forEach((a) => this.log.info(`    ${a}`));
    driver.allowInsecure = allowedDriverFeatures;
  }
  const deniedDriverFeatures = filterInsecureFeatures(this.denyInsecure, automationName);
  if (util.isEmpty(deniedDriverFeatures)) {
    return;
  }
  this.log.info('Explicitly disabling insecure features for this session ' + 'as per the server configuration:');
  deniedDriverFeatures.forEach((a) => this.log.info(`    ${a}`));
  driver.denyInsecure = deniedDriverFeatures;
}

/**
 * Validates the list of allowed/denied server features
 *
 * @param features
 */
function validateFeatures(features: string[]): string[] {
  const validator = (fullName: string) => {
    const errMsg =
      `The full feature name must include both the destination automation name or the ` +
      `'${ALL_DRIVERS_MATCH}' wildcard to apply the feature to all installed drivers, and ` +
      `the feature name split by a colon. Got '${fullName}' instead`;

    const separatorPos = fullName.indexOf(FEATURE_NAME_SEPARATOR);
    if (separatorPos < 0) {
      throw new Error(errMsg);
    }
    const [automationName, featureName] = [fullName.substring(0, separatorPos), fullName.substring(separatorPos + 1)];
    if (!automationName || !featureName) {
      throw new Error(errMsg);
    }
    return fullName;
  };
  return features.map(validator);
}

/**
 * Filters the list of insecure features to only those that are
 * applicable to the given driver.
 * Assumes that all feature names have already been validated
 *
 * The prefix must be the driver's automationName or the wildcard, as documented in the
 * security guide. Prefixes are compared case-insensitively, matching the driver-side
 * `isFeatureEnabled` check.
 *
 * @param features
 * @param automationName
 */
function filterInsecureFeatures(features: string[], automationName?: string): string[] {
  const acceptedPrefixes = new Set(
    [ALL_DRIVERS_MATCH, automationName]
      .filter((name): name is string => Boolean(name))
      .map((name) => name.toLowerCase()),
  );
  const filterFn = (fullName: string) => {
    const separatorPos = fullName.indexOf(FEATURE_NAME_SEPARATOR);
    if (separatorPos <= 0) {
      return false;
    }
    return acceptedPrefixes.has(fullName.substring(0, separatorPos).toLowerCase());
  };
  return features.filter(filterFn);
}
