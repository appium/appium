import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {childForkOptions} from '../../lib/child-env.js';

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

  it('should turn off an env proxy flag that has quotes inside the token', function () {
    process.env.NODE_OPTIONS = '--max-old-space-size=4096 --use-env"-proxy"';
    const {env} = childForkOptions('127.0.0.1');
    assert.equal(env?.NODE_OPTIONS, '--max-old-space-size=4096');
  });

  it('should turn off an env proxy flag whose quotes do not wrap the whole token', function () {
    process.env.NODE_OPTIONS = '--"use-env-proxy"';
    const {env} = childForkOptions('127.0.0.1');
    assert.equal(env?.NODE_OPTIONS, undefined);
  });

  it('should turn off an env proxy flag written with an escaped quote', function () {
    process.env.NODE_OPTIONS = String.raw`--max-old-space-size=4096 --use-env\"-proxy" --title="a\"b" --require "./my path/x.js"`;
    const {env} = childForkOptions('127.0.0.1');
    assert.equal(env?.NODE_OPTIONS, String.raw`--max-old-space-size=4096 --title="a\"b" --require "./my path/x.js"`);
  });

  it('should turn off an env proxy flag written with escaped quotes on both sides', function () {
    process.env.NODE_OPTIONS = String.raw`--max-old-space-size=4096 --use-env\"-proxy\"`;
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

  it('should turn off the env proxy mode when windows spells its names in lowercase', function () {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    Object.defineProperty(process, 'platform', {value: 'win32'});
    process.env.node_options = '--trace-warnings --use-env-proxy';
    process.env.node_use_env_proxy = '1';
    try {
      const {env} = childForkOptions('127.0.0.1');
      assert.equal(env?.node_options, '--trace-warnings');
      assert.equal(env?.node_use_env_proxy, undefined);
    } finally {
      delete process.env.node_options;
      delete process.env.node_use_env_proxy;
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
