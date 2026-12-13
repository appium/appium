import type {DriverClass} from '@appium/types';

export type EmbeddedDriver = {
  driver: DriverClass;
  driverName: string;
  automationName: string;
  platformNames?: string[];
};

type DriverMetadata = {automationName?: unknown; platformNames?: unknown};

/** Resolves an imported class, module namespace or explicit driver descriptor. */
export function describeEmbeddedDriver(value: object): EmbeddedDriver {
  const driver = unwrapEmbeddedDriver(value);
  const declared = driver as DriverClass & DriverMetadata;
  const metadata: DriverMetadata = 'driver' in value && value.driver === driver ? (value as DriverMetadata) : {};
  const {
    automationName = declared.automationName ?? driver.name.replace(/Driver$/, ''),
    platformNames = declared.platformNames,
  } = metadata;
  if (typeof automationName !== 'string' || !automationName.trim()) {
    throw new TypeError('An embedded Appium driver must have a non-empty automationName or class name');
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

function isDriverClass(value: unknown): value is DriverClass {
  return (
    typeof value === 'function' &&
    typeof (value as {prototype?: {createSession?: unknown}}).prototype?.createSession === 'function'
  );
}

/**
 * Accept a direct class or an ESM namespace/default-export wrapper. Requiring
 * exactly one distinct DriverClass keeps ambiguous module namespaces explicit.
 */
function unwrapEmbeddedDriver(value: object): DriverClass {
  if (isDriverClass(value)) {
    return value;
  }
  const candidates = new Set<DriverClass>();
  if (value && typeof value === 'object') {
    for (const exported of Object.values(value)) {
      if (isDriverClass(exported)) {
        candidates.add(exported);
      }
    }
  }
  if (candidates.size !== 1) {
    throw new TypeError(
      `A useDrivers module entry must expose exactly one Appium driver class; found ${candidates.size}`,
    );
  }
  return [...candidates][0];
}
