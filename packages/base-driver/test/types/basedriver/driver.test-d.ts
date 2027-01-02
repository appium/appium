import {BaseDriverCapConstraints, Capabilities, Driver, DriverOpts, ExternalDriver} from '@appium/types';
import {expectAssignable, expectType} from 'tsd';

import {diagnoseCaps, getMergedConstraints} from '../../../lib/basedriver/capabilities.js';
import {BaseDriver} from '../../../lib/basedriver/driver.js';

expectAssignable<Driver<BaseDriverCapConstraints>>(
  new BaseDriver<BaseDriverCapConstraints>({} as DriverOpts<BaseDriverCapConstraints>),
);
expectAssignable<ExternalDriver<BaseDriverCapConstraints>>(
  new BaseDriver<BaseDriverCapConstraints>({} as DriverOpts<BaseDriverCapConstraints>),
);

const customDriver = new BaseDriver<{customCap: {isString: true}}>({} as DriverOpts<{customCap: {isString: true}}>);
const merged = getMergedConstraints(customDriver);
expectType<Readonly<BaseDriverCapConstraints & {customCap: {isString: true}}>>(merged);

const diagnostics = diagnoseCaps({}, merged);
if (diagnostics.valid) {
  expectType<Capabilities<Readonly<BaseDriverCapConstraints & {customCap: {isString: true}}>>>(diagnostics.caps);
} else {
  expectType<Record<string, unknown> | null>(diagnostics.caps);
}

type Settings = {filter: string; enabled: boolean};
declare const driver: Driver<BaseDriverCapConstraints, {}, Settings>;
declare const baseDriver: BaseDriver<BaseDriverCapConstraints, {}, Settings>;
expectType<Readonly<Partial<Settings>> | undefined>(driver.initialSettings);
expectType<Readonly<Partial<Settings>> | undefined>(baseDriver.initialSettings);
expectType<string | undefined>(baseDriver.initialSettings?.filter);
