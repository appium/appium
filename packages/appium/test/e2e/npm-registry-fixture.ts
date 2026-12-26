import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';

import {fs, tempDir} from '@appium/support';

import {APPIUM_VER} from '../../lib/helpers/build.js';
import {npm} from '../../lib/utils/index.js';

/** Shared dependency used to verify that npm installs the drivers' transitive dependencies. */
export const DRIVER_DEPENDENCY = '@appium/test-registry-dependency';

interface DriverPackage {
  name: string;
  driverName?: string;
  versions: string[];
  distTags: Record<string, string>;
}

/** Loopback registry whose env isolates npm's registry, cache, npmrc files and proxy settings. */
export interface DriverRegistry {
  env: Record<string, string>;
  close: () => Promise<void>;
}

/** Serves real npm tarballs for test drivers on an ephemeral loopback port. */
export async function startDriverRegistry(packages: DriverPackage[]): Promise<DriverRegistry> {
  const directory = await tempDir.openDir();
  const metadata = new Map<string, string>();
  const tarballs = new Map<string, Buffer>();
  const server = createRegistryServer(tarballs, metadata);
  const close = async () => {
    try {
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    } finally {
      await fs.rimraf(directory);
    }
  };

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dependency = {name: DRIVER_DEPENDENCY, versions: ['1.0.0'], distTags: {latest: '1.0.0'}};
    const appium = {name: 'appium', versions: [APPIUM_VER], distTags: {latest: APPIUM_VER}};
    for (const pkg of [appium, dependency, ...packages]) {
      metadata.set(pkg.name, await buildPackument(pkg, directory, url, tarballs));
    }
    // Empty config files keep the developer's own npmrc (for example a scoped registry) out of the tests.
    const userConfig = path.join(directory, 'user.npmrc');
    const globalConfig = path.join(directory, 'global.npmrc');
    await Promise.all([userConfig, globalConfig].map((file) => fs.writeFile(file, '')));
    return {
      env: {
        npm_config_registry: url,
        npm_config_noproxy: '127.0.0.1',
        npm_config_cache: path.join(directory, 'cache'),
        npm_config_userconfig: userConfig,
        npm_config_globalconfig: globalConfig,
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function createRegistryServer(tarballs: Map<string, Buffer>, metadata: Map<string, string>) {
  return createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const tarball = tarballs.get(pathname);
    if (tarball) {
      response.writeHead(200, {'Content-Type': 'application/octet-stream'});
      response.end(tarball);
    } else {
      const manifest = metadata.get(pathname.slice(1));
      response.writeHead(manifest ? 200 : 404, {'Content-Type': 'application/json'});
      response.end(manifest ?? JSON.stringify({error: 'not found'}));
    }
  });
}

async function buildPackument(
  {name, driverName, versions, distTags}: DriverPackage,
  directory: string,
  url: string,
  tarballs: Map<string, Buffer>,
) {
  const versionsByName: Record<string, object> = {};
  const packageDir = path.join(directory, driverName ?? name);
  await fs.mkdirp(packageDir);
  await fs.writeFile(path.join(packageDir, 'index.cjs'), 'exports.TestDriver = class TestDriver {};\n');
  for (const version of versions) {
    const manifest = driverName
      ? {
          name,
          version,
          main: 'index.cjs',
          dependencies: {[DRIVER_DEPENDENCY]: '^1.0.0'},
          peerDependencies: {appium: APPIUM_VER},
          appium: {
            driverName,
            automationName: driverName,
            platformNames: ['Test'],
            mainClass: 'TestDriver',
          },
        }
      : {name, version, main: 'index.cjs'};
    const {tarballPath, data, integrity} = await packVersion(packageDir, directory, manifest);
    tarballs.set(tarballPath, data);
    versionsByName[version] = {...manifest, dist: {tarball: url + tarballPath, integrity}};
  }
  return JSON.stringify({name, versions: versionsByName, 'dist-tags': distTags});
}

async function packVersion(packageDir: string, directory: string, manifest: object) {
  await fs.writeFile(path.join(packageDir, 'package.json'), JSON.stringify(manifest));
  const {json} = await npm.exec(
    'pack',
    [packageDir, '--pack-destination', directory, '--ignore-scripts', '--offline'],
    {cwd: directory, json: true},
  );
  // npm 12 keys pack results by package name. Earlier versions return an array.
  const [{filename}] = Object.values(json as Record<string, {filename: string}>);
  const data = await fs.readFile(path.join(directory, filename));
  const tarballPath = `/tarballs/${filename}`;
  const integrity = `sha512-${createHash('sha512').update(data).digest('base64')}`;
  return {tarballPath, data, integrity};
}
