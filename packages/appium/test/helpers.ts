import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

import {net} from '@appium/support';
import type {Browser} from 'webdriverio';

import {insertAppiumPrefixes} from '../lib/helpers/capability.js';

const TEST_HOST = '127.0.0.1';

const FAKE_DRIVER_DIR = path.dirname(fileURLToPath(import.meta.resolve('@appium/fake-driver/package.json')));
const FAKE_PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.resolve('@appium/fake-plugin/package.json')));

/** This is the monorepo root. */
const PROJECT_ROOT = path.join(FAKE_DRIVER_DIR, '..', '..');

/** Path to Appium package */
const APPIUM_ROOT = path.join(PROJECT_ROOT, 'packages', 'appium');

/** Path to fake app fixture `.xml` (as understood by `FakeDriver`) */
const TEST_FAKE_APP = path.join(FAKE_DRIVER_DIR, 'test', 'fixtures', 'app.xml');

const BASE_CAPS = {
  automationName: 'Fake',
  platformName: 'Fake',
  deviceName: 'Fake',
  app: TEST_FAKE_APP,
};

const W3C_PREFIXED_CAPS = {...insertAppiumPrefixes(BASE_CAPS)};

const W3C_CAPS = {
  alwaysMatch: {...W3C_PREFIXED_CAPS},
  firstMatch: [{}],
};

let TEST_PORT: Promise<number> | undefined;

async function getTestPort(): Promise<number> {
  TEST_PORT ??= net.getFreePort().catch((err: unknown) => {
    // do not cache a failed lookup
    TEST_PORT = undefined;
    throw err;
  });
  return await TEST_PORT;
}

function resolveFixture(filename: string, ...pathParts: string[]): string {
  return path.join(APPIUM_ROOT, 'test', 'fixtures', filename, ...pathParts);
}

/**
 * Asserts that `array` contains at least one element deeply equal to `expected`.
 */
function assertArrayIncludesDeep(array: readonly unknown[], expected: unknown): void {
  assert.ok(array.some((item) => isDeepStrictEqual(item, expected)));
}

/** Check the first live clock event without assuming how many ticks fit in a time window. */
async function assertClockEvent(driver: Browser): Promise<void> {
  const event = 'appium:clock.currentTime';
  await driver.sessionSubscribe({events: [event]});
  // WebdriverIO's typed on() overloads only list standard BiDi events.
  const events: NodeJS.EventEmitter = driver;
  const tick = Promise.withResolvers<{time: number}>();
  const timer = setTimeout(() => tick.reject(new Error(`No ${event} event within 5s`)), 5000);
  let validated = false;
  try {
    events.on(event, tick.resolve);
    events.on('error', tick.reject);
    assert.ok(Number.isFinite((await tick.promise).time));
    validated = true;
  } finally {
    clearTimeout(timer);
    events.off(event, tick.resolve);
    events.off('error', tick.reject);
    // A disconnect during cleanup must not hide the original failure.
    await driver.sessionUnsubscribe({events: [event]}).catch((err: unknown) => {
      if (validated) {
        throw err;
      }
    });
  }
}

export {
  APPIUM_ROOT,
  assertArrayIncludesDeep,
  assertClockEvent,
  BASE_CAPS,
  FAKE_DRIVER_DIR,
  FAKE_PLUGIN_DIR,
  getTestPort,
  PROJECT_ROOT,
  resolveFixture,
  TEST_FAKE_APP,
  TEST_HOST,
  W3C_CAPS,
  W3C_PREFIXED_CAPS,
};
