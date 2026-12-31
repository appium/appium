import type {Driver, ExternalDriver} from '@appium/types';

declare const driver: Driver;
declare const externalDriver: ExternalDriver;
driver.onUnexpectedShutdown(() => {});
driver.onUnexpectedShutdown((err: Error) => err.message);
driver.onUnexpectedShutdown(async (err: Error, teardown?: Promise<void>) => await teardown);
externalDriver.onUnexpectedShutdown((err: Error, teardown?: Promise<void>) => teardown);
