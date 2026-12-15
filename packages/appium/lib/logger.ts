import {logger} from '@appium/support';

export const APPIUM_LOGGER_NAME = 'Appium';

export const log = logger.getLogger(APPIUM_LOGGER_NAME);

/**
 * A log line produced while arguments were parsed, before the log sink exists.
 */
export interface DeferredLogMessage {
  /** The line to log once filters can see it. */
  text: string;
  /** The line to log when the filter rules cannot be loaded. */
  fallback: string;
}
