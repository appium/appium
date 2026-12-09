import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {BIDI_COMMANDS, METHOD_MAP} from '@appium/base-driver';
import type {ExternalDriver, Plugin} from '@appium/types';

import {type InspectorHost, listCommands, listExtensions} from '../../lib/inspector-commands.js';

// Param names follow the @appium/types contracts (either-of arrays only in `required`), except for the
// numeric names, which check that the converters drop names that are not strings.
class FakeDriver {
  static newMethodMap = {
    '/session/:sessionId/fake': {
      GET: {command: 'getFake', deprecated: true, info: 'Reads fake'},
      POST: {
        command: 'setFake',
        payloadParams: {
          required: ['value', ['alpha', 'beta'], 42],
          optional: ['extra', 'gamma'],
        },
      },
    },
    '/session/:sessionId/fake/empty': {
      POST: {command: 'emptyFake', payloadParams: {}},
    },
  };
  static newBidiCommands = {
    'fake:module': {
      doThing: {
        command: 'doFakeThing',
        info: 'Does a thing',
        params: {required: ['first', ['either', 'or'], 7], optional: ['last']},
      },
      noParams: {command: 'fakeNoParams', deprecated: true, params: {}},
    },
  };
  static executeMethodMap = {
    'fake: run': {
      command: 'runFake',
      info: 'Runs fake',
      params: {required: ['script', ['args', 'arguments']], optional: ['timeout']},
    },
    'fake: noop': {command: 'noopFake', deprecated: true},
  };
}

class FakePlugin {
  static newMethodMap = {
    '/session/:sessionId/plugin-route': {
      DELETE: {command: 'removeThing', payloadParams: {optional: ['force']}},
    },
  };
  static newBidiCommands = {
    'plugin:module': {
      ping: {command: 'pluginPing'},
    },
  };
  static executeMethodMap = {
    'plugin: ping': {command: 'pluginPing', params: {optional: ['payload']}},
  };
}

class BarePlugin {}

function createHost(driver: object | null, plugins: object[]): InspectorHost & {calls: string[]} {
  const calls: string[] = [];
  return {
    calls,
    driverForSession(sessionId: string) {
      calls.push(`driver:${sessionId}`);
      return driver as ExternalDriver | null;
    },
    pluginsForSession(sessionId?: string | null) {
      calls.push(`plugins:${sessionId}`);
      return plugins as Plugin[];
    },
  };
}

function createSessionHost(): InspectorHost & {calls: string[]} {
  return createHost(new FakeDriver(), [new FakePlugin(), new BarePlugin()]);
}

/** Drops `undefined` fields the same way the JSON response does. */
function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

async function commandsFor(host: InspectorHost, sessionId?: string) {
  const {rest, bidi} = toJson(await listCommands.call(host, sessionId));
  assert.ok(rest && bidi);
  return {rest, bidi};
}

async function extensionsFor(host: InspectorHost, sessionId?: string) {
  const {rest} = toJson(await listExtensions.call(host, sessionId));
  assert.ok(rest);
  return {rest};
}

describe('inspector commands', function () {
  describe('listCommands', function () {
    it('should list only base commands when there is no session', async function () {
      const host = createSessionHost();
      const res = await commandsFor(host);

      assert.deepEqual(host.calls, []);
      assert.deepEqual(Object.keys(res.rest.base), Object.keys(METHOD_MAP));
      assert.deepEqual(Object.keys(res.bidi.base), Object.keys(BIDI_COMMANDS));
      assert.deepEqual(res.rest.base['/session/:sessionId/url'].POST, {
        command: METHOD_MAP['/session/:sessionId/url'].POST.command,
        params: [{name: 'url', required: true}],
      });
      assert.deepEqual(res.bidi.base.session.subscribe, {
        command: BIDI_COMMANDS.session.subscribe.command,
        params: [
          {name: 'events', required: true},
          {name: 'contexts', required: false},
          {name: 'userContexts', required: false},
        ],
      });
      assert.deepEqual(res.rest.driver, {});
      assert.deepEqual(res.rest.plugins, {});
      assert.deepEqual(res.bidi.driver, {});
      assert.deepEqual(res.bidi.plugins, {});
    });

    it('should convert the driver REST method map of the session', async function () {
      const host = createSessionHost();
      const res = await commandsFor(host, 'abc');

      assert.deepEqual(host.calls, ['driver:abc', 'plugins:abc']);
      assert.deepEqual(res.rest.driver, {
        '/session/:sessionId/fake': {
          GET: {command: 'getFake', deprecated: true, info: 'Reads fake'},
          POST: {
            command: 'setFake',
            params: [
              {name: 'value', required: true},
              {name: 'alpha', required: false},
              {name: 'extra', required: false},
              {name: 'gamma', required: false},
            ],
          },
        },
        '/session/:sessionId/fake/empty': {
          POST: {command: 'emptyFake'},
        },
      });
    });

    it('should key plugin REST commands by plugin class name', async function () {
      const res = await commandsFor(createSessionHost(), 'abc');

      assert.deepEqual(res.rest.plugins, {
        FakePlugin: {
          '/session/:sessionId/plugin-route': {
            DELETE: {command: 'removeThing', params: [{name: 'force', required: false}]},
          },
        },
        BarePlugin: {},
      });
    });

    it('should convert driver and plugin BiDi commands of the session', async function () {
      const res = await commandsFor(createSessionHost(), 'abc');

      assert.deepEqual(res.bidi.driver, {
        'fake:module': {
          doThing: {
            command: 'doFakeThing',
            info: 'Does a thing',
            params: [
              {name: 'first', required: true},
              {name: 'either', required: false},
              {name: 'last', required: false},
            ],
          },
          noParams: {command: 'fakeNoParams', deprecated: true},
        },
      });
      assert.deepEqual(res.bidi.plugins, {
        FakePlugin: {'plugin:module': {ping: {command: 'pluginPing'}}},
        BarePlugin: {},
      });
    });

    it('should still list plugin commands when the session has no driver', async function () {
      const host = createHost(null, [new FakePlugin()]);
      const res = await commandsFor(host, 'gone');

      assert.deepEqual(host.calls, ['driver:gone', 'plugins:gone']);
      assert.deepEqual(res.rest.driver, {});
      assert.deepEqual(res.bidi.driver, {});
      assert.deepEqual(Object.keys(res.rest.plugins ?? {}), ['FakePlugin']);
      assert.deepEqual(Object.keys(res.bidi.plugins ?? {}), ['FakePlugin']);
    });
  });

  describe('listExtensions', function () {
    it('should return empty maps when there is no session', async function () {
      const host = createSessionHost();
      const res = await extensionsFor(host);

      assert.deepEqual(host.calls, []);
      assert.deepEqual(res, {rest: {driver: {}, plugins: {}}});
    });

    it('should convert driver and plugin execute method maps of the session', async function () {
      const host = createSessionHost();
      const res = await extensionsFor(host, 'abc');

      assert.deepEqual(host.calls, ['driver:abc', 'plugins:abc']);
      assert.deepEqual(res.rest.driver, {
        'fake: run': {
          command: 'runFake',
          info: 'Runs fake',
          params: [
            {name: 'script', required: true},
            {name: 'args', required: false},
            {name: 'timeout', required: false},
          ],
        },
        'fake: noop': {command: 'noopFake', deprecated: true},
      });
      assert.deepEqual(res.rest.plugins, {
        FakePlugin: {'plugin: ping': {command: 'pluginPing', params: [{name: 'payload', required: false}]}},
        BarePlugin: {},
      });
    });

    it('should still list plugin extensions when the session has no driver', async function () {
      const res = await extensionsFor(createHost(null, [new FakePlugin()]), 'gone');

      assert.deepEqual(res.rest.driver, {});
      assert.deepEqual(Object.keys(res.rest.plugins ?? {}), ['FakePlugin']);
    });
  });
});
