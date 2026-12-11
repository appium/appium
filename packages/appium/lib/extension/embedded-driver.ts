import type {DriverClass} from '@appium/types';

export type EmbeddedDriver = {
  driver: DriverClass;
  driverName: string;
  automationName: string;
  platformNames?: string[];
};

/** Derives the driver name, automation name and supported platforms from an imported driver class. */
export function describeEmbeddedDriver(driver: DriverClass): EmbeddedDriver {
  const {automationName: declaredAutomationName, platformNames} = driver as DriverClass & {
    automationName?: unknown;
    platformNames?: unknown;
  };
  const automationName =
    typeof declaredAutomationName === 'string' ? declaredAutomationName : driver.name.replace(/Driver$/, '');
  if (!automationName) {
    throw new TypeError('An embedded Appium driver must have a class name or static automationName');
  }
  if (
    platformNames !== undefined &&
    (!Array.isArray(platformNames) ||
      !platformNames.length ||
      platformNames.some((name) => typeof name !== 'string' || !name.trim()))
  ) {
    throw new TypeError('An embedded driver platformNames must be a non-empty array of platform names');
  }
  const driverName = automationName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (!driverName) {
    throw new TypeError(`Could not derive a driver name from automationName '${automationName}'`);
  }
  return {
    driver,
    driverName,
    automationName,
    platformNames: platformNames === undefined ? undefined : [...(platformNames as string[])],
  };
}
