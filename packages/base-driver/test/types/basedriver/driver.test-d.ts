import {BaseDriverCapConstraints, Driver, DriverOpts, ExternalDriver} from '@appium/types';
import {expectAssignable, expectType} from 'tsd';

import {BaseDriver} from '../../../lib/basedriver/driver.js';

expectAssignable<Driver<BaseDriverCapConstraints>>(
  new BaseDriver<BaseDriverCapConstraints>({} as DriverOpts<BaseDriverCapConstraints>),
);
expectAssignable<ExternalDriver<BaseDriverCapConstraints>>(
  new BaseDriver<BaseDriverCapConstraints>({} as DriverOpts<BaseDriverCapConstraints>),
);

type Settings = {filter: string; enabled: boolean};
declare const driver: Driver<BaseDriverCapConstraints, {}, Settings>;
declare const baseDriver: BaseDriver<BaseDriverCapConstraints, {}, Settings>;
expectType<Readonly<Partial<Settings>> | undefined>(driver.initialSettings);
expectType<Readonly<Partial<Settings>> | undefined>(baseDriver.initialSettings);
expectType<string | undefined>(baseDriver.initialSettings?.filter);
