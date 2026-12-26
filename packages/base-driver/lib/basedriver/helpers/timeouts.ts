import {inspect} from 'node:util';

import {util} from '@appium/support';
import type {AppiumLogger, Timeouts, TimeoutValue} from '@appium/types';

import {errors} from '../../protocol/errors.js';

/** Standard timeout names and their local state fields and command setters. */
export const W3C_TIMEOUTS = [
  {name: 'script', property: 'scriptTimeoutMs', setter: 'setScriptTimeout'},
  {name: 'pageLoad', property: 'pageLoadTimeoutMs', setter: 'setPageLoadTimeout'},
  {name: 'implicit', property: 'implicitWaitMs', setter: 'setImplicitWait'},
] as const;

/** Validate a timeout capability without adding defaults or modifying its values. */
export function deserializeTimeouts(requestedTimeouts: unknown): Partial<Timeouts> {
  const timeouts: Partial<Timeouts> = {};
  if (requestedTimeouts === undefined) {
    return timeouts;
  }
  if (!util.isPlainObject(requestedTimeouts)) {
    throw new errors.InvalidArgumentError('The timeouts capability must be a JSON object');
  }
  const requested = requestedTimeouts as Record<string, unknown>;
  for (const {name} of W3C_TIMEOUTS) {
    const value = requested[name];
    if (value !== undefined) {
      validateTimeoutValue(value, name);
      timeouts[name] = value;
    }
  }
  return timeouts;
}

/** Validate a standard timeout value shared by New Session and Set Timeouts. */
export function validateTimeoutValue(value: unknown, name: keyof Timeouts): asserts value is TimeoutValue {
  if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
    throw new errors.InvalidArgumentError(
      `Invalid ${name} timeout value ${inspect(value)}: expected null or a non-negative safe integer`,
    );
  }
}

/** The longest delay Node timers support. A timer with a longer delay runs after 1ms. */
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Called when the timeout is set, because the timer itself is started after every command. */
export function warnIfCommandTimeoutIsCapped(log: AppiumLogger, ms: number): void {
  if (ms > MAX_TIMER_DELAY_MS) {
    const maxDays = (MAX_TIMER_DELAY_MS / (24 * 60 * 60 * 1000)).toFixed(2);
    log.warn(
      `The requested new command timeout of ${ms / 1000} seconds is too long. ` +
        `The session will be stopped after ${MAX_TIMER_DELAY_MS / 1000} seconds (about ${maxDays} days) without a command`,
    );
  }
}
