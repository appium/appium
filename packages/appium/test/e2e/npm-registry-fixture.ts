import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';

import {fs, tempDir} from '@appium/support';

import {APPIUM_VER} from '../../lib/helpers/build.js';
import {npm} from '../../lib/utils/index.js';

interface DriverPackage {
  name: string;
  driverName: string;
  versions: string[];
  distTags: Record<string, string>;
}

/** Serves real npm tarballs for test drivers on an ephemeral loopback port. */
export async function startDriverRegistry(packages: DriverPackage[]) {
  const directory = await tempDir.openDir();
  const metadata = new Map<string, string>();
  const tarballs = new Map<string, Buffer>();
  const server = createServer((request, response) => {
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
    for (const {name, driverName, versions, distTags} of packages) {
      const versionsByName: Record<string, object> = {};
      const packageDir = path.join(directory, driverName);
      await fs.mkdirp(packageDir);
      await fs.writeFile(path.join(packageDir, 'index.cjs'), 'exports.TestDriver = class TestDriver {};\n');
      for (const version of versions) {
        const manifest = {
          name,
          version,
          main: 'index.cjs',
          peerDependencies: {appium: APPIUM_VER},
          appium: {
            driverName,
            automationName: driverName,
            platformNames: ['Test'],
            mainClass: 'TestDriver',
          },
        };
        await fs.writeFile(path.join(packageDir, 'package.json'), JSON.stringify(manifest));
        const {json} = await npm.exec(
          'pack',
          [packageDir, '--pack-destination', directory, '--ignore-scripts', '--offline'],
          {cwd: directory, json: true},
        );
        const [{filename}] = json as {filename: string}[];
        const data = await fs.readFile(path.join(directory, filename));
        const tarballPath = `/tarballs/${filename}`;
        tarballs.set(tarballPath, data);
        versionsByName[version] = {
          ...manifest,
          dist: {
            tarball: url + tarballPath,
            integrity: `sha512-${createHash('sha512').update(data).digest('base64')}`,
          },
        };
      }
      metadata.set(name, JSON.stringify({name, versions: versionsByName, 'dist-tags': distTags}));
    }
    return {env: {npm_config_registry: url, npm_config_cache: path.join(directory, 'cache')}, close};
  } catch (error) {
    await close();
    throw error;
  }
}
