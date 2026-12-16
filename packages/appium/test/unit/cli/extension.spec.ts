import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it, mock} from 'node:test';

import {fs, tempDir} from '@appium/support';
import {createSandbox} from 'sinon';
import type {SinonFakeTimers} from 'sinon';
import * as YAML from 'yaml';

import {DRIVER_TYPE} from '../../../lib/constants.js';
import {loadExtensions} from '../../../lib/extension/index.js';
import {Manifest} from '../../../lib/extension/manifest/manifest.js';
import {resolveManifestLockfilePath, resolveManifestPath, withManifestLock} from '../../../lib/utils/index.js';

const sandbox = createSandbox();
let clock: SinonFakeTimers;

afterEach(function () {
  sandbox.restore();
});

/** Runs a behavior under a lock and keeps the lock until `release()`; resolves once it is held. */
async function holdLock(withLock: (behavior: () => Promise<void>) => Promise<unknown>) {
  const held = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  const done = withLock(async () => {
    held.resolve();
    await hold.promise;
  });
  await Promise.race([held.promise, done]);
  return {release: hold.resolve, done};
}

/** Fakes the timers the lock polling relies on, so waiting for a lock takes no real time. */
function startFakeTime() {
  clock = sandbox.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
}

/** Advances the fake time, yielding real turns so the file system calls can complete. */
async function advanceFakeTime(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    await clock.tickAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Waits until a waiting lock caller has failed to take the lock, retried after the fake time passed
 * and still found it taken. The pending poll timer is the proof of a failed attempt.
 */
async function observeBlocked() {
  const untilPolling = async () => {
    for (let i = 0; i < 1000 && clock.countTimers() === 0; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(clock.countTimers() > 0, 'the caller did not wait for the lock');
  };
  await untilPolling();
  await clock.tickAsync(100);
  await untilPolling();
}

/** Advances the fake time until the promise settles. */
async function settleFakeTime<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 1000 && !settled; i++) {
    await advanceFakeTime(100);
  }
  assert.ok(settled, 'the promise did not settle');
  return await promise;
}

const FAKE_DRIVER_MANIFEST = {
  pkgName: '@appium/fake-driver',
  version: '1.0.0',
  automationName: 'Fake',
  platformNames: ['Fake'],
  mainClass: 'FakeDriver',
  installType: 'npm',
  installSpec: '@appium/fake-driver',
  installPath: '',
  // Satisfies any Appium version, so `validate()` (now run on every manifest reload) doesn't
  // fall into `getGenericConfigWarnings()`'s peer-dependency check, which needs a real `list()`
  // on the command class -- unlike `execute()`, not something `FakeExtensionCommand` stands in for.
  appiumVersion: '*',
};

let executeCalls: any[];
let errAndQuitCalls: any[];
let lockFileUnderTest: string;

/** Stands in for `DriverCliCommand`/`PluginCliCommand` so `execute()` never touches npm/network. */
class FakeExtensionCommand {
  config: any;
  json: boolean;

  constructor({config, json}: {config: any; json: boolean}) {
    this.config = config;
    this.json = json;
  }

  printPendingValidationSummary(): void {}

  async execute(args: any): Promise<Record<string, unknown>> {
    executeCalls.push(args);
    if (args.throwError) {
      throw new Error(args.throwError);
    }
    return {installedExtensionsSnapshot: {...this.config.installedExtensions}};
  }
}

describe('runExtensionCommand', function () {
  // `driver-command.js`/`plugin-command.js` must be mocked before `extension.js` is first
  // imported (see the `before()` hook below), so its type can't come from a normal value import.
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  let runExtensionCommand: (typeof import('../../../lib/cli/extension.js'))['runExtensionCommand'];
  let appiumHome: string;

  // `driver-command.js`/`plugin-command.js` are mocked once here (before the first import of
  // `extension.js`, which statically imports both) so every test below shares the same fake
  // command class; per-test behavior is driven entirely through the `args` passed at call time.
  before(async function () {
    mock.module('../../../lib/cli/driver-command.js', {defaultExport: FakeExtensionCommand});
    mock.module('../../../lib/cli/plugin-command.js', {defaultExport: FakeExtensionCommand});
    // Records the lock file's existence synchronously, at the exact moment `errAndQuit` is
    // invoked -- the real `errAndQuit` calls `process.exit()`, which (unlike a plain `throw`)
    // never unwinds through a pending `finally`, so only a same-tick check can tell whether the
    // lock was actually released before this ran.
    mock.module('../../../lib/cli/utils.js', {
      namedExports: {
        errAndQuit(json: boolean, msg: unknown) {
          errAndQuitCalls.push({json, msg, lockFileExistedAtCallTime: existsSync(lockFileUnderTest)});
        },
        JSON_SPACES: 4,
      },
    });
    ({runExtensionCommand} = await import('../../../lib/cli/extension.js'));
  });

  after(function () {
    mock.reset();
  });

  beforeEach(async function () {
    executeCalls = [];
    errAndQuitCalls = [];
    appiumHome = await tempDir.openDir();
    Manifest.getInstance.cache = new Map();
  });

  afterEach(async function () {
    await fs.rimraf(appiumHome);
  });

  it('acquires and releases the manifest lock around the command', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);
    const lockFile = await resolveManifestLockfilePath(appiumHome);

    assert.strictEqual(await fs.exists(lockFile), false);
    await runExtensionCommand(
      {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true} as any,
      driverConfig,
    );
    assert.strictEqual(executeCalls.length, 1);
    assert.strictEqual(await fs.exists(lockFile), false);
  });

  it('does not hold the manifest lock while a `run` command executes', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);
    const lockFile = await resolveManifestLockfilePath(appiumHome);
    let lockExistedDuringRun: boolean | undefined;
    const executeMock = mock.method(FakeExtensionCommand.prototype, 'execute', async () => {
      lockExistedDuringRun = existsSync(lockFile);
      return {};
    });
    try {
      await runExtensionCommand(
        {subcommand: DRIVER_TYPE, driverCommand: 'run', suppressOutput: true} as any,
        driverConfig,
      );
    } finally {
      executeMock.mock.restore();
    }
    assert.strictEqual(lockExistedDuringRun, false);
  });

  it('still releases the lock when the command throws', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);
    const lockFile = await resolveManifestLockfilePath(appiumHome);

    await assert.rejects(
      runExtensionCommand(
        {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true, throwError: 'boom'} as any,
        driverConfig,
      ),
      /boom/,
    );
    assert.strictEqual(await fs.exists(lockFile), false);
  });

  it('releases the lock before handing a non-suppressed error to errAndQuit', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);
    lockFileUnderTest = await resolveManifestLockfilePath(appiumHome);

    await runExtensionCommand(
      {subcommand: DRIVER_TYPE, driverCommand: 'list', throwError: 'boom'} as any,
      driverConfig,
    );

    assert.strictEqual(errAndQuitCalls.length, 1);
    assert.strictEqual(errAndQuitCalls[0].lockFileExistedAtCallTime, false);
    assert.strictEqual(await fs.exists(lockFileUnderTest), false);
  });

  it('re-reads the manifest under the lock, picking up changes written after the initial load', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);
    assert.deepStrictEqual(driverConfig.installedExtensions, {});

    // Simulate another CLI process installing a driver after this process's own startup read
    // but before this command actually runs.
    const manifestPath = await resolveManifestPath(appiumHome);
    const onDisk = YAML.parse(await fs.readFile(manifestPath, 'utf8'));
    onDisk.drivers.fake = FAKE_DRIVER_MANIFEST;
    await fs.writeFile(manifestPath, YAML.stringify(onDisk), 'utf8');

    // The in-memory config still reflects the state from the initial `loadExtensions()` read.
    assert.deepStrictEqual(driverConfig.installedExtensions, {});

    const result = await runExtensionCommand(
      {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true} as any,
      driverConfig,
    );

    assert.ok('fake' in (result as any).installedExtensionsSnapshot);
    // `installedExtensions` is a live getter, so the same `config` object the caller already
    // held onto also reflects the reload -- it isn't stuck on the pre-lock snapshot.
    assert.ok('fake' in driverConfig.installedExtensions);
  });

  it('revalidates the reloaded manifest, dropping conflicting entries and refreshing derived duplicate-name tracking', async function () {
    const {driverConfig} = await loadExtensions(appiumHome);

    // Simulate another process installing a *second* driver -- claiming the same `automationName`
    // as the first -- while this process was waiting for the lock. A plain re-read (with no
    // revalidation) would let both stand; only revalidating against fresh `knownAutomationNames`
    // catches the conflict.
    const manifestPath = await resolveManifestPath(appiumHome);
    const onDisk = YAML.parse(await fs.readFile(manifestPath, 'utf8'));
    onDisk.drivers.fake = FAKE_DRIVER_MANIFEST;
    onDisk.drivers['fake-2'] = {...FAKE_DRIVER_MANIFEST, pkgName: '@appium/fake-driver-2'};
    await fs.writeFile(manifestPath, YAML.stringify(onDisk), 'utf8');

    await runExtensionCommand(
      {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true} as any,
      driverConfig,
    );

    // Only one of the two same-`automationName` drivers should survive revalidation.
    assert.deepStrictEqual(Object.keys(driverConfig.installedExtensions), ['fake']);

    const errorMessages: string[] = [];
    driverConfig.printValidationSummary({warn() {}, error: (msg?: string) => void errorMessages.push(msg ?? '')});
    assert.ok(errorMessages.some((msg) => msg.includes('Multiple drivers claim support for the same automationName')));
  });

  it('still lists installed extensions when the manifest directory is read-only', async function () {
    // Populate a valid, current-schema manifest first (needs to write), then lock the directory
    // down the way a preinstalled, read-only `APPIUM_HOME` would be -- e.g. `driver list
    // --installed` against a container image built with the manifest already baked in. The lock
    // lives under the OS temp dir (see `resolveManifestLockfilePath`), not alongside the
    // manifest, so this doesn't depend on `appiumHome` being writable at all.
    const {driverConfig} = await loadExtensions(appiumHome);
    const manifestDir = path.dirname(await resolveManifestPath(appiumHome));
    await fs.chmod(manifestDir, 0o555);
    try {
      const result = await runExtensionCommand(
        {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true} as any,
        driverConfig,
      );
      assert.ok(result);
    } finally {
      await fs.chmod(manifestDir, 0o755);
    }
  });

  it('still serializes writes when the manifest directory is non-writable but the manifest file itself is writable', async function () {
    // A non-writable directory blocks creating new entries in it (e.g. a colocated lockfile),
    // but not overwriting an existing file's contents -- so a lock derived from directory
    // writability alone would falsely conclude nothing could race a write here, when the
    // manifest file itself remains fully writable. This is exactly the setup used above and in
    // `loadExtensions`'s read-only test, so it's what's actually being locked that matters here.
    const {driverConfig} = await loadExtensions(appiumHome);
    const manifestDir = path.dirname(await resolveManifestPath(appiumHome));
    await fs.chmod(manifestDir, 0o555);
    try {
      const first = await holdLock((behavior) => withManifestLock(appiumHome, behavior));
      startFakeTime();

      let secondResolved = false;
      const secondPromise = runExtensionCommand(
        {subcommand: DRIVER_TYPE, driverCommand: 'list', suppressOutput: true} as any,
        driverConfig,
      ).then((result) => {
        secondResolved = true;
        return result;
      });

      // If the non-writable directory made `runExtensionCommand` skip locking, it would resolve
      // almost immediately here instead of waiting for `firstLockPromise` to release the lock.
      await observeBlocked();
      assert.strictEqual(secondResolved, false);

      first.release();
      await settleFakeTime(Promise.all([first.done, secondPromise]));
      assert.strictEqual(secondResolved, true);
    } finally {
      await fs.chmod(manifestDir, 0o755);
    }
  });
});

describe('loadExtensions', function () {
  let appiumHome: string;

  beforeEach(async function () {
    appiumHome = await tempDir.openDir();
    Manifest.getInstance.cache = new Map();
  });

  afterEach(async function () {
    await fs.rimraf(appiumHome);
  });

  it('waits for another process holding the manifest lock instead of reading/writing around it', async function () {
    const held = await holdLock((behavior) => withManifestLock(appiumHome, behavior));
    startFakeTime();

    let loadResolved = false;
    const loadPromise = loadExtensions(appiumHome).then((result) => {
      loadResolved = true;
      return result;
    });

    // `loadExtensions()` has nothing to do before it needs the lock, so if it isn't actually
    // waiting on the same lock file, it would resolve almost immediately here.
    await observeBlocked();
    assert.strictEqual(loadResolved, false);

    held.release();
    await settleFakeTime(Promise.all([held.done, loadPromise]));
    assert.strictEqual(loadResolved, true);
  });

  it('succeeds against a read-only manifest directory when no write is needed', async function () {
    // Populate a valid, current-schema manifest normally first (needs to write).
    await loadExtensions(appiumHome);
    Manifest.getInstance.cache = new Map();

    const manifestDir = path.dirname(await resolveManifestPath(appiumHome));
    await fs.chmod(manifestDir, 0o555);
    try {
      const {driverConfig} = await loadExtensions(appiumHome);
      assert.deepStrictEqual(driverConfig.installedExtensions, {});
      // The lock lives under the user's home dir, not `manifestDir`, and is released once
      // acquired -- i.e. it was never blocked by `manifestDir`'s permissions in the first place.
      assert.strictEqual(await fs.exists(await resolveManifestLockfilePath(appiumHome)), false);
    } finally {
      await fs.chmod(manifestDir, 0o755);
    }
  });
});

describe('resolveManifestLockfilePath', function () {
  let appiumHome: string;

  beforeEach(async function () {
    appiumHome = await tempDir.openDir();
    resolveManifestLockfilePath.cache = new Map();
  });

  afterEach(async function () {
    await fs.rimraf(appiumHome);
  });

  it('shares one lock between a symlink alias and its real target', async function () {
    const symlinkParent = await tempDir.openDir();
    const symlinkPath = path.join(symlinkParent, 'appium-home-alias');
    await fs.symlink(appiumHome, symlinkPath);
    try {
      const first = await holdLock((behavior) => withManifestLock(appiumHome, behavior));
      startFakeTime();

      let secondResolved = false;
      const secondPromise = withManifestLock(symlinkPath, async () => {}).then(() => {
        secondResolved = true;
      });

      // If the symlink alias hashed to a different lock identity than its real target, this
      // would resolve almost immediately instead of waiting on `firstLockPromise`.
      await observeBlocked();
      assert.strictEqual(secondResolved, false);

      first.release();
      await settleFakeTime(Promise.all([first.done, secondPromise]));
      assert.strictEqual(secondResolved, true);
    } finally {
      await fs.rimraf(symlinkParent);
    }
  });

  it('shares one lock for the same APPIUM_HOME regardless of TMPDIR', async function () {
    const originalTmpdir = process.env.TMPDIR;
    try {
      process.env.TMPDIR = await tempDir.openDir();
      const first = await holdLock((behavior) => withManifestLock(appiumHome, behavior));
      startFakeTime();

      process.env.TMPDIR = await tempDir.openDir();
      resolveManifestLockfilePath.cache = new Map();
      let secondResolved = false;
      const secondPromise = withManifestLock(appiumHome, async () => {}).then(() => {
        secondResolved = true;
      });

      // If the lock path were derived from `os.tmpdir()`, changing `TMPDIR` between the two
      // calls would give the second one a different lock file, resolving almost immediately.
      await observeBlocked();
      assert.strictEqual(secondResolved, false);

      first.release();
      await settleFakeTime(Promise.all([first.done, secondPromise]));
      assert.strictEqual(secondResolved, true);
    } finally {
      if (originalTmpdir === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = originalTmpdir;
      }
    }
  });
});

describe('manifest lock vs. a read-only default APPIUM_HOME (~/.appium)', function () {
  // `resolveManifestLockfilePath` roots the lock at the OS-reported home dir -- mock `node:os`
  // so this test's read-only chmod never touches the real user's actual home, then re-import
  // `env.js` fresh (after the mock is registered) so its own `homedir()` binding picks it up.
  let fakeHomeDir: string;
  // `env.js` is re-imported fresh below (after the `node:os` mock is registered), so its type
  // can't come from a normal value import.
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  let envModule: typeof import('../../../lib/utils/env.js');
  let importCounter = 0;

  before(function () {
    // `env.ts` only imports `homedir` from `node:os`, so that's the only export this needs to
    // provide (some of `os`'s other exports, e.g. `constants`, aren't configurable and can't be
    // included in a synthetic module's `namedExports` at all).
    mock.module('node:os', {namedExports: {homedir: () => fakeHomeDir}});
  });

  after(function () {
    mock.reset();
  });

  beforeEach(async function () {
    fakeHomeDir = await tempDir.openDir();
    envModule = await import(`../../../lib/utils/env.js?t=${importCounter++}`);
  });

  afterEach(async function () {
    await fs.rimraf(fakeHomeDir);
  });

  it('keeps the lock outside the default APPIUM_HOME entirely', async function () {
    const appiumHome = path.join(fakeHomeDir, '.appium');
    const lockFile = await envModule.resolveManifestLockfilePath(appiumHome);
    assert.strictEqual(path.relative(appiumHome, lockFile).startsWith('..'), true);
  });

  it('still allows a read that needs no write, and still serializes concurrent access, when ~/.appium as a whole is read-only', async function () {
    const appiumHome = path.join(fakeHomeDir, '.appium');
    Manifest.getInstance.cache = new Map();
    const manifest = Manifest.getInstance(appiumHome);
    // Populate a valid, current-schema manifest first (needs to write, before locking it down).
    await envModule.withManifestLock(appiumHome, () => manifest.read());

    await fs.chmod(appiumHome, 0o555);
    try {
      // "loading/listing": a read that doesn't need to write should still succeed.
      await assert.doesNotReject(envModule.withManifestLock(appiumHome, () => manifest.read()));

      // "lock contention": two commands sharing this (read-only) APPIUM_HOME should still
      // serialize -- i.e. the read-only directory must not make the lock a no-op.
      const first = await holdLock((behavior) => envModule.withManifestLock(appiumHome, behavior));
      startFakeTime();

      let secondResolved = false;
      const secondPromise = envModule
        .withManifestLock(appiumHome, async () => {})
        .then(() => {
          secondResolved = true;
        });

      await observeBlocked();
      assert.strictEqual(secondResolved, false);

      first.release();
      await settleFakeTime(Promise.all([first.done, secondPromise]));
      assert.strictEqual(secondResolved, true);
    } finally {
      await fs.chmod(appiumHome, 0o755);
    }
  });
});
