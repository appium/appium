import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import type {Server} from 'node:http';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {gzipSync} from 'node:zlib';

import {fs, tempDir} from '@appium/support';

import DriverCommand from '../../../lib/cli/driver-command.js';
import {loadExtensions} from '../../../lib/extension/index.js';
import {Manifest} from '../../../lib/extension/manifest/manifest.js';
import {NPM} from '../../../lib/utils/npm.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT = new Date(Date.now() - DAY_MS).toISOString();
// version -> publish time; the newest releases are younger than a day
const RELEASES: Record<string, string> = {
  '1.0.0': '2020-01-01T00:00:00.000Z',
  '1.1.0': '2021-01-01T00:00:00.000Z',
  '1.2.0': RECENT,
  '2.0.0': RECENT,
};

/** Minimal ustar archive with a single file */
function tar(name: string, content: string): Buffer {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0' + '00', 257);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding, Buffer.alloc(1024)]);
}

// package name -> `latest` dist-tag and the deprecated versions; `withdrawn` makes npm skip its `latest` for ranges
const PACKAGES: Record<
  string,
  {
    latest: string;
    deprecated?: string;
    releases?: Record<string, string>;
    servers?: Record<string, string>;
    allowScripts?: Record<string, unknown>;
  }
> = {
  // `1.0.0` declares a malformed policy
  pkg: {latest: '2.0.0', allowScripts: {'1.0.0': [{native: true}], '1.1.0': {native: true}}},
  withdrawn: {latest: '1.2.0', deprecated: '1.2.0'},
  // `3.0.0` needs a newer server; only `2.1.0` is too recent for the release settings
  majors: {
    latest: '3.0.0',
    releases: {
      '1.0.0': '2020-01-01T00:00:00.000Z',
      '2.0.0': '2021-01-01T00:00:00.000Z',
      '3.0.0': '2022-01-01T00:00:00.000Z',
      '2.1.0': RECENT,
    },
    servers: {'3.0.0': '^999.0.0', '2.0.0': '*', '2.1.0': '*', '1.0.0': '*'},
  },
};

/** A registry that serves the packages above, with the publish time of each version */
async function startRegistry(): Promise<{server: Server; url: string}> {
  const tarballs = new Map<string, Buffer>();
  for (const [name, {releases = RELEASES}] of Object.entries(PACKAGES)) {
    for (const version of Object.keys(releases)) {
      tarballs.set(`${name}-${version}.tgz`, gzipSync(tar('package/package.json', JSON.stringify({name, version}))));
    }
  }
  const server = createServer((req, res) => {
    const send = (code: number, body: Buffer | string, type: string) => {
      res.writeHead(code, {'content-type': type});
      res.end(body);
    };
    const tarball = tarballs.get(path.posix.basename(req.url ?? ''));
    const meta = PACKAGES[(req.url ?? '').slice(1)];
    if (meta) {
      const name = (req.url as string).slice(1);
      const {releases = RELEASES, servers = {}, allowScripts = {}} = meta;
      const base = `http://127.0.0.1:${(server.address() as {port: number}).port}`;
      send(
        200,
        JSON.stringify({
          name,
          'dist-tags': {latest: meta.latest},
          versions: Object.fromEntries(
            Object.keys(releases).map((version) => {
              const data = tarballs.get(`${name}-${version}.tgz`) as Buffer;
              return [
                version,
                {
                  name,
                  version,
                  allowScripts: allowScripts[version],
                  deprecated: version === meta.deprecated ? 'withdrawn' : undefined,
                  // like real extensions, declare both fields: npm prints a lone field without its name
                  ...(servers[version] && {
                    peerDependencies: {appium: servers[version]},
                    dependencies: {'some-dep': '^1.0.0'},
                  }),
                  dist: {
                    tarball: `${base}/${name}/-/${name}-${version}.tgz`,
                    shasum: createHash('sha1').update(data).digest('hex'),
                    integrity: `sha512-${createHash('sha512').update(data).digest('base64')}`,
                  },
                },
              ];
            }),
          ),
          time: {created: releases['1.0.0'], modified: RECENT, ...releases},
        }),
        'application/json',
      );
    } else if (tarball) {
      send(200, tarball, 'application/octet-stream');
    } else {
      send(404, '{"error":"not found"}', 'application/json');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {server, url: `http://127.0.0.1:${(server.address() as {port: number}).port}/`};
}

// Runs the real npm against a controlled registry, so the release settings are really applied
describe('utils/npm release settings', function () {
  const npm = new NPM();
  const savedEnv: Record<string, string | undefined> = {};
  let server: Server;
  let registry: string;
  let root: string;
  let supportsMinReleaseAge = false;

  /** A project folder whose `.npmrc` points to the registry and has the given settings */
  async function createProject(settings: string): Promise<string> {
    const cwd = await tempDir.openDir();
    await fs.writeFile(path.join(cwd, 'package.json'), '{}');
    await fs.writeFile(path.join(cwd, '.npmrc'), `registry=${registry}\n${settings}\n`);
    return cwd;
  }

  before(async function () {
    ({server, url: registry} = await startRegistry());
    root = await tempDir.openDir();
    // keep the user and global npm configuration and cache out of the test
    for (const [key, value] of Object.entries({
      npm_config_userconfig: path.join(root, 'user.npmrc'),
      npm_config_globalconfig: path.join(root, 'global.npmrc'),
      npm_config_cache: path.join(root, 'cache'),
      npm_config_update_notifier: 'false',
    })) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    // older npm versions do not know the setting and silently ignore it
    const cwd = await createProject('');
    const {stdout} = await npm.exec('config', ['get', 'min-release-age'], {cwd});
    supportsMinReleaseAge = stdout.trim() !== 'undefined';
    await fs.rimraf(cwd);
  });

  after(async function () {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await new Promise((resolve) => server.close(resolve));
    await fs.rimraf(root);
  });

  const lookups = async (settings: string) => {
    const cwd = await createProject(settings);
    try {
      return {
        latest: await npm.getLatestVersion(cwd, 'pkg'),
        safeFrom100: await npm.getLatestSafeUpgradeVersion(cwd, 'pkg', '1.0.0'),
        safeFrom110: await npm.getLatestSafeUpgradeVersion(cwd, 'pkg', '1.1.0'),
        safeFrom120: await npm.getLatestSafeUpgradeVersion(cwd, 'pkg', '1.2.0'),
      };
    } finally {
      await fs.rimraf(cwd);
    }
  };

  it('picks the newest versions without release settings', async function () {
    assert.deepStrictEqual(await lookups(''), {
      latest: '2.0.0',
      safeFrom100: '1.2.0',
      safeFrom110: '1.2.0',
      safeFrom120: '1.2.0',
    });
  });

  it('respects `before`', async function () {
    assert.deepStrictEqual(await lookups('before=2021-06-01'), {
      latest: '1.1.0',
      safeFrom100: '1.1.0',
      safeFrom110: '1.1.0',
      // no allowed upgrade remains: the installed version is newer than the cutoff
      safeFrom120: null,
    });
  });

  it('respects `min-release-age`', async function (t) {
    if (!supportsMinReleaseAge) {
      return t.skip('npm does not support min-release-age');
    }
    assert.deepStrictEqual(await lookups('min-release-age=30'), {
      latest: '1.1.0',
      safeFrom100: '1.1.0',
      safeFrom110: '1.1.0',
      safeFrom120: null,
    });
  });

  it('resolves with null if nothing is old enough', async function () {
    assert.deepStrictEqual(await lookups('before=2019-01-01'), {
      latest: null,
      safeFrom100: null,
      safeFrom110: null,
      safeFrom120: null,
    });
  });

  it('lets a deprecated `latest` resolve differently from the range of the installed major', async function () {
    const cwd = await createProject('');
    try {
      assert.strictEqual(await npm.getLatestVersion(cwd, 'withdrawn'), '1.2.0');
      assert.strictEqual(await npm.getLatestSafeUpgradeVersion(cwd, 'withdrawn', '1.0.0'), '1.1.0');
    } finally {
      await fs.rimraf(cwd);
    }
  });

  for (const settings of ['before=2024-01-01', 'min-release-age=30']) {
    it(`falls back to a release that is eligible under \`${settings}\` if the latest one needs a newer server`, async function (t) {
      if (settings.startsWith('min-release-age') && !supportsMinReleaseAge) {
        return t.skip('npm does not support min-release-age');
      }
      const cwd = await createProject(settings);
      try {
        Manifest.getInstance.cache = new Map();
        const {driverConfig} = await loadExtensions(cwd);
        Object.assign(driverConfig.installedExtensions, {
          fake: {
            version: '1.0.0',
            pkgName: 'majors',
            automationName: 'Fake',
            platformNames: ['Fake'],
            mainClass: 'FakeDriver',
            installType: 'npm',
            installSpec: 'majors',
            installPath: '',
          },
        });
        const updates = await (new DriverCommand({config: driverConfig, json: true}) as any).checkForExtensionUpdate(
          'fake',
        );
        assert.deepStrictEqual(updates, {
          current: '1.0.0',
          safeUpdate: null,
          unsafeUpdate: '2.0.0',
          incompatibleUpdate: {version: '3.0.0', serverRange: '^999.0.0'},
        });
      } finally {
        await fs.rimraf(cwd);
      }
    });
  }

  it('reads the policy of a version and rejects a malformed one', async function () {
    const cwd = await createProject('');
    try {
      const policy = async (version: string) =>
        (await npm.resolveRegistryPackage(cwd, `pkg@${version}`, 'pkg'))?.allowScripts;
      assert.deepStrictEqual(await policy('1.1.0'), {native: true});
      assert.deepStrictEqual(await policy('1.0.0'), {});
      assert.deepStrictEqual(await policy('1.2.0'), {});
    } finally {
      await fs.rimraf(cwd);
    }
  });

  it('resolves with null for an unpublished package', async function () {
    const cwd = await createProject('');
    try {
      assert.strictEqual(await npm.getLatestVersion(cwd, 'missing'), null);
    } finally {
      await fs.rimraf(cwd);
    }
  });
});
