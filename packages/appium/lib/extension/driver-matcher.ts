import type {DriverConfig} from './driver-config.js';

type DriverMatcher = Pick<DriverConfig, 'findMatchingDriver' | 'automationNames'>;
type MatcherHost = {readonly driverConfig: Pick<DriverMatcher, 'automationNames'>};

// Server-local selections belong to the lifetime of the umbrella driver. An
// init-only caller keeps the installed configuration and has no selection.
const selections = new WeakMap<MatcherHost, DriverMatcher>();

export function setDriverMatcher(host: MatcherHost, matcher: DriverMatcher): void {
  selections.set(host, matcher);
}

/** Session matching and driver feature scopes must use the same selection. */
export function getDriverMatcher<T extends MatcherHost>(host: T): DriverMatcher | T['driverConfig'] {
  return selections.get(host) ?? host.driverConfig;
}
