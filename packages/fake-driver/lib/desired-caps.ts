import type {Constraints} from '@appium/types';

export const desiredCapConstraints = {
  app: {
    presence: true,
    isString: true,
  },
  runClock: {
    isBoolean: true,
  },
  // proxies the BiDi connections of the session to this WebSocket URL
  bidiProxyUrl: {
    isString: true,
  },
} as const satisfies Constraints;

export type FakeDriverConstraints = typeof desiredCapConstraints;
