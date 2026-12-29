import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs, tempDir} from '@appium/support';
import type {AppiumServer, WSServer} from '@appium/types';
import type {Express, Request, Response} from 'express';

type RouteHandler = (req: Request, res: Response) => Promise<void>;

describe('first upload to a new server', function () {
  const content = Buffer.from('application content');
  const item = {name: 'app.apk', sha1: createHash('sha1').update(content).digest('hex')};
  let root: string;
  let originalRoot: string | undefined;
  let webSockets: Record<string, WSServer>;
  let callAdd: () => Promise<{status: number; value: any}>;

  beforeEach(async function () {
    root = await tempDir.openDir();
    originalRoot = process.env.APPIUM_STORAGE_ROOT;
    webSockets = {};
    callAdd = await loadAddRoute(webSockets, item);
  });

  afterEach(async function () {
    if (originalRoot === undefined) {
      delete process.env.APPIUM_STORAGE_ROOT;
    } else {
      process.env.APPIUM_STORAGE_ROOT = originalRoot;
    }
    for (const server of Object.values(webSockets)) {
      server.close();
    }
    await fs.rimraf(root);
  });

  it('should receive the data which is sent right after the connection is opened', {timeout: 5000}, async function () {
    process.env.APPIUM_STORAGE_ROOT = root;
    const {value} = await callAdd();

    const status = Promise.withResolvers<string>();
    webSockets[value.ws.events].emit(
      'connection',
      Object.assign(new EventEmitter(), {OPEN: 1, readyState: 1, send: status.resolve}),
    );
    const stream = Object.assign(new EventEmitter(), {close: () => {}});
    webSockets[value.ws.stream].emit('connection', stream);
    setImmediate(() => {
      stream.emit('message', content);
      stream.emit('close');
    });

    assert.deepEqual(JSON.parse(await status.promise), {value: {success: true, ...item}});
    assert.deepEqual(await fs.readFile(path.join(root, item.name)), content);
  });

  it('should report an error if the storage cannot be created', async function () {
    const file = path.join(root, 'file');
    await fs.writeFile(file, '');
    process.env.APPIUM_STORAGE_ROOT = path.join(file, 'storage');
    const {status, value} = await callAdd();
    assert.equal(status, 500);
    assert.equal(value.error, 'unknown error');
    assert.deepEqual(webSockets, {});

    process.env.APPIUM_STORAGE_ROOT = root;
    assert.equal((await callAdd()).status, 200);
  });
});

let loadsCount = 0;

/** Loads a new copy of the plugin, because the storage is only created once per module. */
async function loadAddRoute(webSockets: Record<string, WSServer>, body: Record<string, string>) {
  const pluginUrl = new URL(`../../lib/plugin.js?copy=${++loadsCount}`, import.meta.url);
  const {StoragePlugin} = await import(pluginUrl.href);
  const routes: Record<string, RouteHandler> = {};
  const register = (route: string, handler: RouteHandler) => {
    routes[route] = handler;
  };
  await StoragePlugin.updateServer(
    {get: register, post: register} as unknown as Express,
    {
      basePath: '',
      getWebSocketHandlers: async () => webSockets,
      addWebSocketHandler: async (route: string, server: WSServer) => {
        webSockets[route] = server;
      },
      removeWebSocketHandler: async (route: string) => delete webSockets[route],
    } as unknown as AppiumServer,
  );

  return async () => {
    const result = {status: 0, value: undefined as any};
    const res = {
      set: () => res,
      status: (code: number) => {
        result.status = code;
        return res;
      },
      send: ({value}: {value: any}) => {
        result.value = value;
        return res;
      },
    };
    await routes['/appium/storage/add']({body} as Request, res as unknown as Response);
    return result;
  };
}
