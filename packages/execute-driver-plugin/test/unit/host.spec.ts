import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {childForkOptions, connectHost, isLocalServerHost} from '../../lib/host.js';

describe('host', function () {
  describe('isLocalServerHost', function () {
    for (const host of [
      'localhost',
      'LOCALHOST',
      '127.0.0.1',
      '127.0.0.2',
      '127.1',
      '0x7f.1',
      '2130706433',
      '::1',
      '::',
      '0.0.0.0',
      '::ffff:127.0.0.1',
      '::ffff:7f00:2',
    ]) {
      it(`should treat ${host} as local`, function () {
        assert.equal(isLocalServerHost(host), true);
      });
    }

    for (const host of ['192.168.1.5', '128.0.0.1', '::ffff:c0a8:105', 'example.com', 'not a host']) {
      it(`should not treat ${host} as local`, function () {
        assert.equal(isLocalServerHost(host), false);
      });
    }
  });

  describe('connectHost', function () {
    const bound = (address: string) => ({address: () => ({address, family: 'IPv6', port: 4723})});

    it('should use the bound address for localhost', function () {
      assert.equal(connectHost('localhost', bound('::1')), '::1');
    });

    it('should keep localhost if the bound address is unknown', function () {
      assert.equal(connectHost('localhost', {address: () => null}), 'localhost');
      assert.equal(connectHost('localhost'), 'localhost');
    });

    it('should keep a literal address', function () {
      assert.equal(connectHost('127.0.0.1', bound('::1')), '127.0.0.1');
    });
  });

  describe('childForkOptions', function () {
    const names = ['NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY', 'NODE_OPTIONS'] as const;
    let saved: Partial<Record<(typeof names)[number], string>>;

    beforeEach(function () {
      saved = {};
      for (const name of names) {
        saved[name] = process.env[name];
      }
      for (const name of names) {
        delete process.env[name];
      }
    });

    afterEach(function () {
      for (const name of names) {
        if (saved[name] === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = saved[name];
        }
      }
    });

    it('should append the host to NO_PROXY as written', function () {
      process.env.NO_PROXY = 'LOCALHOST';
      assert.equal(childForkOptions('localhost').env?.NO_PROXY, 'LOCALHOST,localhost');
    });

    it('should set NO_PROXY when it is empty', function () {
      assert.equal(childForkOptions('127.0.0.1').env?.NO_PROXY, '127.0.0.1');
    });

    it('should turn off the env proxy mode of Node', function () {
      process.env.NODE_USE_ENV_PROXY = '1';
      process.env.NODE_OPTIONS = '--max-old-space-size=4096 --use-env-proxy';
      process.execArgv.push('--use-env-proxy');
      try {
        const {env, execArgv} = childForkOptions('127.0.0.1');
        assert.equal(env?.NODE_USE_ENV_PROXY, undefined);
        assert.equal(env?.NODE_OPTIONS, '--max-old-space-size=4096');
        assert.ok(!execArgv?.includes('--use-env-proxy'));
      } finally {
        process.execArgv.pop();
      }
    });

    it('should turn off a quoted env proxy flag in NODE_OPTIONS', function () {
      process.env.NODE_OPTIONS = '--max-old-space-size=4096 "--use-env-proxy"';
      const {env} = childForkOptions('127.0.0.1');
      assert.equal(env?.NODE_OPTIONS, '--max-old-space-size=4096');
    });

    it('should keep other NODE_OPTIONS values with escaped quotes and spaces', function () {
      process.env.NODE_OPTIONS = String.raw`--title="a\"b" --use-env-proxy --require "./my path/x.js"`;
      const {env} = childForkOptions('127.0.0.1');
      assert.equal(env?.NODE_OPTIONS, String.raw`--title="a\"b" --require "./my path/x.js"`);
    });

    it('should turn off the underscore spelling of the env proxy flag', function () {
      process.env.NODE_OPTIONS = '--use_env_proxy';
      process.execArgv.push('--use_env_proxy');
      try {
        const {env, execArgv} = childForkOptions('127.0.0.1');
        assert.equal(env?.NODE_OPTIONS, undefined);
        assert.ok(!execArgv?.includes('--use_env_proxy'));
      } finally {
        process.execArgv.pop();
      }
    });
  });
});
