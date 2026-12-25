import type {DriverClass, DriverType} from '@appium/types';
import type {ExtPackageJson} from 'appium/types/index.js';
import {satisfies} from 'semver';

import {APPIUM_VER} from '../helpers/build.js';
import {log} from '../logger.js';
import {manifestValidator} from './manifest/index.js';

export type EmbeddedDriver = {
  driver: DriverClass;
  driverName: string;
  automationName: string;
  platformNames: string[];
  version: string;
};

/** Validates the driver's own package metadata and resolves its declared export. */
export function describeEmbeddedDriver(value: object): EmbeddedDriver {
  const {driver, packageJson} = (value ?? {}) as {driver?: unknown; packageJson?: ExtPackageJson<DriverType>};
  if (!packageJson || typeof packageJson !== 'object') {
    throw new TypeError('An embedded driver requires {driver, packageJson}. An ESM driver must expose ./package.json.');
  }
  const {appium, name: pkgName, version} = packageJson;
  if (typeof appium?.driverName !== 'string' || !appium.driverName.trim()) {
    throw new TypeError('An embedded driver requires a non-empty packageJson.appium.driverName');
  }
  const {driverName, automationName, platformNames, mainClass} = appium;
  const problems = [
    ...manifestValidator.getCommonManifestProblems({pkgName, version, mainClass}),
    ...manifestValidator.getDriverManifestProblems(appium),
  ];
  if (problems.length) {
    throw new TypeError(`Invalid embedded driver packageJson: ${problems.map(({err}) => err).join(' ')}`);
  }
  if (!mainClass.trim() || !automationName.trim() || platformNames.some((name) => !name.trim())) {
    throw new TypeError('Embedded driver mainClass, automationName and platformNames must not be blank');
  }

  const resolved =
    driver && typeof driver === 'object' && Object.hasOwn(driver, mainClass)
      ? (driver as Record<string, unknown>)[mainClass]
      : driver;
  if (!isDriverClass(resolved)) {
    throw new TypeError(`Expected an Appium driver class or a module exporting '${mainClass}' from '${pkgName}'`);
  }
  const peer = packageJson.peerDependencies?.appium;
  if (typeof peer === 'string' && !satisfies(APPIUM_VER, peer, {includePrerelease: true})) {
    log.warn(
      `Embedded driver '${driverName}' (package '${pkgName}') requires Appium ${peer}, but the current version is v${APPIUM_VER}.`,
    );
  }
  return {driver: resolved, driverName, automationName, platformNames: [...platformNames], version};
}

function isDriverClass(value: unknown): value is DriverClass {
  return (
    typeof value === 'function' &&
    typeof (value as {prototype?: {createSession?: unknown}}).prototype?.createSession === 'function'
  );
}
