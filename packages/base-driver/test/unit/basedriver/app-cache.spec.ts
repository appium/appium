import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile} from 'node:child_process';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it, mock} from 'node:test';
import {setImmediate as nextLoop} from 'node:timers/promises';
import {promisify} from 'node:util';

import {fs, tempDir} from '@appium/support';
import type {ConfigureAppOptions, PostProcessOptions, PostProcessResult} from '@appium/types';

import {configureApp} from '../../../lib/basedriver/helpers/index.js';

const HOUR_MS = 60 * 60 * 1000;

describe('configureApp', function () {
  let root: string;
  let appPath: string;

  before(async function () {
    root = await tempDir.openDir();
    appPath = path.join(root, 'app.apk');
    await fs.writeFile(appPath, 'content');
  });

  after(async function () {
    await fs.rimraf(root);
  });

  it('should run a queued configuration in its own async context', async function () {
    const storage = new AsyncLocalStorage<string>();
    const seen: Record<string, string | undefined> = {};
    // onPostProcess runs inside the app cache lock
    const finishFirst = Promise.withResolvers<void>();
    const probe = (id: string, gate?: Promise<void>) => async () => {
      seen[id] = storage.getStore();
      await gate;
      return undefined;
    };
    const configure = (id: string, gate?: Promise<void>) =>
      storage.run(id, () => configureApp(appPath, {supportedExtensions: ['.apk'], onPostProcess: probe(id, gate)}));

    const first = configure('first', finishFirst.promise);
    const second = configure('second');
    finishFirst.resolve();
    await Promise.all([first, second]);

    assert.deepEqual(seen, {first: 'first', second: 'second'});
  });

  it('should pass the hash of the current package to onPostProcess', async function () {
    const seen: PostProcessOptions[] = [];
    const localApp = path.join(root, 'hashed.apk');
    const unpackedApp = path.join(root, 'hashed-unpacked.apk');
    const appFolder = path.join(root, 'folder.apk');
    await fs.mkdirp(appFolder);
    await fs.writeFile(unpackedApp, 'unpacked');
    const configure = async (app: string) =>
      await configureApp(app, {
        supportedExtensions: ['.apk'],
        onPostProcess: async (options) => {
          seen.push(options);
          return app === localApp ? {appPath: unpackedApp} : undefined;
        },
      });

    await fs.writeFile(localApp, 'build 1');
    const firstHash = await fs.hash(localApp);
    await configure(localApp);
    await fs.writeFile(localApp, 'build 2');
    await configure(localApp);
    await configure(appFolder);

    assert.deepEqual(
      seen.map(({packageHash, cachedAppInfo}) => [packageHash, cachedAppInfo?.packageHash]),
      [
        [firstHash, undefined],
        [await fs.hash(localApp), firstHash],
        [null, undefined],
      ],
    );
  });

  it('should delete an expired app when the process exits', async function () {
    const unpackedApp = path.join(root, 'expired-unpacked.apk');
    await fs.writeFile(unpackedApp, 'unpacked');
    const script = `
      const [helpersUrl, app, unpackedApp] = process.argv.slice(1);
      const {configureApp} = await import(helpersUrl);
      await configureApp(app, {supportedExtensions: ['.apk'], onPostProcess: async () => ({appPath: unpackedApp})});
      const now = performance.now() + ${25 * HOUR_MS};
      performance.now = () => now;
    `;
    const helpersUrl = new URL('../../../lib/basedriver/helpers/index.js', import.meta.url).href;
    await promisify(execFile)(process.execPath, [
      '--input-type=module',
      '--eval',
      script,
      helpersUrl,
      appPath,
      unpackedApp,
    ]);

    assert.equal(await fs.exists(unpackedApp), false);
  });

  describe('with several sessions using the same link', function () {
    let server: http.Server;
    let link: string;
    let build: string;
    let etag: string | undefined;

    beforeEach(async function (t) {
      build = 'build 1';
      etag = undefined;
      server = http.createServer((req, res) => {
        const headers = etag ? {etag} : {};
        const isNotModified = !!etag && req.headers['if-none-match'] === etag;
        res.writeHead(isNotModified ? 304 : 200, headers);
        res.end(isNotModified ? undefined : build);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      // The cache is shared between tests
      link = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${encodeURIComponent(t.name)}/app.apk`;
    });

    afterEach(function () {
      mock.timers.reset();
      mock.restoreAll();
      server.closeAllConnections();
      server.close();
    });

    const configure = async () => await configureApp(link, {supportedExtensions: ['.apk']});

    it('should not delete an app that another session has received', async function () {
      const first = await configure();
      build = 'build 2';
      const second = await configure();

      assert.equal(await fs.readFile(first, 'utf8'), 'build 1');
      assert.equal(await fs.readFile(second, 'utf8'), 'build 2');
    });

    it('should not delete a damaged app that another session has received', async function () {
      etag = '"1"';
      const first = await configure();
      // for example, the session has signed the app
      await fs.writeFile(first, 'signed build 1');
      const second = await configure();

      assert.equal(await fs.readFile(first, 'utf8'), 'signed build 1');
      assert.equal(await fs.readFile(second, 'utf8'), 'build 1');
    });

    it('should not pass a damaged app to onPostProcess as a cached one', async function () {
      etag = '"1"';
      const seen: unknown[] = [];
      const configureWithHook = async () =>
        await configureApp(link, {
          supportedExtensions: ['.apk'],
          onPostProcess: async ({cachedAppInfo, appPath}) => {
            seen.push(cachedAppInfo);
            return {appPath: appPath!};
          },
        });
      const first = await configureWithHook();
      await fs.writeFile(first, 'damaged');
      const second = await configureWithHook();

      assert.deepEqual(seen, [undefined, undefined]);
      assert.equal(await fs.readFile(second, 'utf8'), 'build 1');
    });

    it('should keep a replaced app that has been returned to the cache', async function () {
      // unpacks each build to its own place
      const onPostProcess = async ({appPath}: PostProcessOptions) => {
        const unpackedPath = path.join(root, `${await fs.hash(appPath!)}.apk`);
        await fs.mv(appPath!, unpackedPath, {clobber: true});
        return {appPath: unpackedPath};
      };
      const configureUnpacked = async () => await configureApp(link, {supportedExtensions: ['.apk'], onPostProcess});

      const first = await configureUnpacked();
      mock.timers.enable({apis: ['setTimeout']});
      build = 'build 2';
      const second = await configureUnpacked();
      build = 'build 1';
      assert.equal(await configureUnpacked(), first);
      mock.timers.tick(10 * 60 * 1000);
      mock.timers.reset();

      while (await fs.exists(second)) {
        await nextLoop();
      }
      assert.equal(await fs.readFile(first, 'utf8'), 'build 1');
    });

    it('should keep a replaced app that is being returned to the cache when its time is over', async function () {
      let onUnpacked = () => {};
      const onPostProcess = async ({appPath}: PostProcessOptions) => {
        const unpackedPath = path.join(root, `late-${await fs.hash(appPath!)}.apk`);
        await fs.mv(appPath!, unpackedPath, {clobber: true});
        onUnpacked();
        return {appPath: unpackedPath};
      };
      const configureUnpacked = async () => await configureApp(link, {supportedExtensions: ['.apk'], onPostProcess});

      const first = await configureUnpacked();
      mock.timers.enable({apis: ['setTimeout']});
      build = 'build 2';
      await configureUnpacked();
      build = 'build 1';
      onUnpacked = () => {
        mock.timers.tick(10 * 60 * 1000);
        mock.timers.reset();
      };
      assert.equal(await configureUnpacked(), first);
      // The removal has had its turn when the next call is done
      await configureApp(link, {supportedExtensions: ['.apk'], onPostProcess: async () => undefined});
      assert.equal(await fs.readFile(first, 'utf8'), 'build 1');
    });

    it('should not fail if a replaced app cannot be deleted because of too many waiting sessions', async function () {
      const localApp = path.join(root, 'local.apk');
      const configureLocal = async (onPostProcess: () => Promise<PostProcessResult | undefined>) =>
        await configureApp(localApp, {supportedExtensions: ['.apk'], onPostProcess});
      const unpack = async (name: string) => {
        const unpackedPath = path.join(root, name);
        await fs.writeFile(unpackedPath, name);
        return {appPath: unpackedPath};
      };
      await fs.writeFile(localApp, 'local');
      const first = await configureLocal(() => unpack('unpacked-1.apk'));
      mock.timers.enable({apis: ['setTimeout']});
      await configureLocal(() => unpack('unpacked-2.apk'));

      const finishFirst = Promise.withResolvers<undefined>();
      const sessions = [configureLocal(() => finishFirst.promise)];
      for (let i = 0; i < 1000; i++) {
        sessions.push(configureLocal(async () => undefined));
      }
      mock.timers.tick(10 * 60 * 1000);
      mock.timers.reset();
      // An unhandled rejection would fail the test here
      await nextLoop();
      finishFirst.resolve(undefined);
      await Promise.all(sessions);
      assert.equal(await fs.exists(first), true);
    });

    it('should not delete the cached app if a new one cannot be cached', async function () {
      const configureWithHook = async (onPostProcess: ConfigureAppOptions['onPostProcess']) =>
        await configureApp(link, {supportedExtensions: ['.apk'], onPostProcess});
      const keepApp = async ({appPath}: PostProcessOptions) => ({appPath: appPath!});
      const first = await configureWithHook(keepApp);
      mock.timers.enable({apis: ['setTimeout']});
      build = 'build 2';
      const hash = mock.method(fs, 'hash');
      hash.mock.mockImplementationOnce(async () => {
        throw new Error('cannot be read');
      }, 1);
      await assert.rejects(configureWithHook(keepApp), /cannot be read/);
      mock.timers.tick(10 * 60 * 1000);
      mock.timers.reset();

      // A removal would have had its turn when the next call is done
      await configureWithHook(async () => undefined);
      assert.equal(await fs.exists(first), true);
    });

    it('should not read a new download twice', async function () {
      const hash = mock.method(fs, 'hash');
      await configure();
      assert.equal(hash.mock.callCount(), 1);
    });

    it('should not read the cached app twice if the same file has been downloaded again', async function () {
      const cachedPath = await configure();
      const hash = mock.method(fs, 'hash');
      assert.equal(await configure(), cachedPath);
      assert.equal(hash.mock.calls.filter(({arguments: [file]}) => file === cachedPath).length, 1);
    });

    it('should reuse the cached app if the same file has been downloaded again', async function () {
      const paths = await Promise.all([configure(), configure(), configure()]);

      assert.equal(new Set(paths).size, 1);
      assert.equal(await fs.readFile(paths[0], 'utf8'), 'build 1');
    });

    it('should not reuse a file that onPostProcess has changed for a call without it', async function () {
      const onPostProcess = async ({appPath}: PostProcessOptions) => {
        await fs.writeFile(appPath!, 'processed');
        return {appPath: appPath!};
      };
      await configureApp(link, {supportedExtensions: ['.apk'], onPostProcess});
      assert.equal(await fs.readFile(await configure(), 'utf8'), 'build 1');
    });

    it('should delete a replaced app later', async function () {
      const first = await configure();
      mock.timers.enable({apis: ['setTimeout']});
      build = 'build 2';
      const second = await configure();
      mock.timers.tick(9 * 60 * 1000);
      assert.equal(await fs.exists(first), true);
      mock.timers.tick(60 * 1000);
      mock.timers.reset();

      while (await fs.exists(first)) {
        await nextLoop();
      }
      assert.equal(await fs.exists(second), true);
    });

    describe('when an app expires', function () {
      let now: number;
      let shared: string;

      beforeEach(async function (t) {
        shared = path.join(root, `${t.name}.apk`);
        await fs.writeFile(shared, 'shared');
        now = performance.now();
        mock.method(performance, 'now', () => now);
        mock.timers.enable({apis: ['setTimeout']});
      });

      afterEach(function () {
        // lru-cache remembers the current time until a timer of 1 ms has run, which would affect the next test
        mock.timers.tick(1);
      });

      // A timer that is set during a tick, like the one to delete an expired app, cannot run before the next call
      const passHours = (hours: number) => {
        now += hours * HOUR_MS;
        mock.timers.tick(hours * HOUR_MS);
      };

      const configureQuery = async (
        query: string,
        onPostProcess: ConfigureAppOptions['onPostProcess'] = async () => ({appPath: shared}),
      ) => await configureApp(`${link}?${query}`, {supportedExtensions: ['.apk'], onPostProcess});

      // A removal has had its turn when the next call for the same link is done
      const waitForRemoval = async (query: string) => await configureQuery(query, async () => undefined);

      it('should delete it later even if its link is not requested again', async function () {
        etag = '"1"';
        const expired = await configureApp(`${link}?expired`, {supportedExtensions: ['.apk']});
        const used = await configure();
        const rimraf = mock.method(fs, 'rimraf');
        passHours(23);
        assert.equal(await configure(), used);
        passHours(2);
        await waitForRemoval('expired');
        assert.equal(rimraf.mock.callCount(), 0);
        passHours(1);
        await waitForRemoval('expired');

        assert.deepEqual(
          rimraf.mock.calls.map(({arguments: [file]}) => file),
          [expired],
        );
        assert.equal(await fs.exists(expired), false);
        assert.equal(await fs.exists(used), true);
      });

      it('should keep a file until the last link that uses it expires', async function () {
        await configureQuery('first');
        passHours(23);
        await configureQuery('second');
        passHours(2);
        passHours(1);
        await waitForRemoval('first');
        assert.equal(await fs.exists(shared), true);

        passHours(22);
        passHours(1);
        await waitForRemoval('second');
        assert.equal(await fs.exists(shared), false);
      });

      it('should keep a replaced file that another link still uses', async function () {
        await configureQuery('first');
        await configureQuery('second');
        await configureQuery('first', async ({appPath}) => ({appPath: appPath!}));
        passHours(1);
        await waitForRemoval('first');
        assert.equal(await fs.exists(shared), true);
      });

      it('should keep a file that another link is about to use', async function () {
        await configureQuery('first');
        passHours(23);
        const rimraf = mock.method(fs, 'rimraf');
        await configureQuery('second', async () => {
          passHours(2);
          return {appPath: shared};
        });
        passHours(1);
        await waitForRemoval('first');
        assert.equal(rimraf.mock.callCount(), 0);
      });

      it('should not delete a file early that another link has just replaced', async function () {
        await configureQuery('first');
        await configureQuery('second');
        passHours(23.9);
        await configureQuery('first', async ({appPath}) => ({appPath: appPath!}));
        const rimraf = mock.method(fs, 'rimraf');
        // The second link expires before the replaced file may be deleted
        passHours(0.15);
        assert.equal(rimraf.mock.callCount(), 0);
        passHours(0.2);
        await waitForRemoval('first');
        assert.equal(await fs.exists(shared), false);
      });

      it('should restart the grace period when the next link that used the file is replaced', async function () {
        etag = '"1"';
        await configureQuery('first');
        passHours(23);
        await configureQuery('second');
        passHours(1.1);
        passHours(0.1);
        // The server responds with 304 here, so the file is not cached again
        assert.equal(await configureQuery('second'), shared);
        etag = '"2"';
        await configureQuery('second', async ({appPath}) => ({appPath: appPath!}));
        passHours(0.1);
        await waitForRemoval('first');
        assert.equal(await fs.exists(shared), true);
      });

      it('should not fail if it cannot be deleted', async function () {
        await configure();
        const rimraf = mock.method(fs, 'rimraf', async () => {
          throw new Error('busy');
        });
        passHours(25);
        passHours(1);
        // An unhandled rejection would fail the test here
        await nextLoop();
        assert.equal(rimraf.mock.callCount(), 1);
      });
    });
  });
});
