import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {Driver, DriverMethodDef, HTTPMethod} from '@appium/types';

import {
  ALL_COMMANDS,
  CREATE_SESSION_COMMAND,
  DELETE_SESSION_COMMAND,
  GET_STATUS_COMMAND,
  METHOD_MAP,
  NO_SESSION_ID_COMMANDS,
  routeToCommandName,
} from '../../../lib/protocol/routes/index.js';
import {W3C_ROUTES} from '../../../lib/protocol/routes/w3c.js';

const VALID_METHODS = new Set<HTTPMethod>(['GET', 'POST', 'DELETE']);

function instantiateRoutePath(routePath: string): string {
  return routePath
    .replace(':sessionId', 'test-session-id')
    .replace(':elementId', 'test-element-id')
    .replace(':shadowId', 'test-shadow-id')
    .replace(':name', 'test-name')
    .replace(':propertyName', 'color');
}

describe('protocol/routes/w3c', function () {
  it('should include every W3C route and command in METHOD_MAP and ALL_COMMANDS', function () {
    for (const [routePath, methods] of Object.entries(W3C_ROUTES)) {
      assert.ok(routePath.startsWith('/'), `W3C route must start with '/': ${routePath}`);
      assert.ok(Object.hasOwn(METHOD_MAP, routePath), `METHOD_MAP missing W3C route ${routePath}`);

      for (const [method, spec] of Object.entries(methods) as Array<[HTTPMethod, DriverMethodDef<Driver>]>) {
        assert.ok(VALID_METHODS.has(method), `Unexpected HTTP method ${method} on ${routePath}`);
        assert.ok(spec.command, `W3C route ${method} ${routePath} must specify a command`);
        assert.ok(ALL_COMMANDS.includes(spec.command), `ALL_COMMANDS missing ${spec.command}`);

        if (spec.payloadParams) {
          const flatten = (items: readonly (string | readonly string[])[] = []): string[] =>
            items.flatMap((item) => (typeof item === 'string' ? [item] : [...item]));
          const required = flatten(spec.payloadParams.required);
          const optional = flatten(spec.payloadParams.optional);
          for (const key of [...required, ...optional]) {
            assert.equal(typeof key, 'string');
            assert.ok(key.length > 0, `Empty payload param in ${method} ${routePath}`);
          }
          const overlap = required.filter((k) => optional.includes(k));
          assert.deepEqual(overlap, [], `Overlapping required/optional params on ${method} ${routePath}`);
        }
      }
    }
  });

  it('should define canonical session lifecycle constants and non-session commands', function () {
    assert.equal(CREATE_SESSION_COMMAND, 'createSession');
    assert.equal(DELETE_SESSION_COMMAND, 'deleteSession');
    assert.equal(GET_STATUS_COMMAND, 'getStatus');
    assert.equal(W3C_ROUTES['/session'].POST.command, CREATE_SESSION_COMMAND);
    assert.equal(W3C_ROUTES['/session/:sessionId'].DELETE.command, DELETE_SESSION_COMMAND);
    assert.equal(W3C_ROUTES['/status'].GET.command, GET_STATUS_COMMAND);
    assert.ok(NO_SESSION_ID_COMMANDS.includes(CREATE_SESSION_COMMAND));
    assert.ok(NO_SESSION_ID_COMMANDS.includes(GET_STATUS_COMMAND));
    assert.ok(!NO_SESSION_ID_COMMANDS.includes(DELETE_SESSION_COMMAND));
  });

  it('should resolve every W3C route via routeToCommandName with default and custom base paths', function () {
    for (const [routePath, methods] of Object.entries(W3C_ROUTES)) {
      const concretePath = instantiateRoutePath(routePath);
      for (const [method, spec] of Object.entries(methods) as Array<[HTTPMethod, DriverMethodDef<Driver>]>) {
        assert.equal(
          routeToCommandName(concretePath, method),
          spec.command,
          `Failed default basePath resolution for ${method} ${concretePath}`,
        );
        assert.equal(
          routeToCommandName(`/wd/hub${concretePath}`, method, '/wd/hub'),
          spec.command,
          `Failed custom basePath resolution for ${method} /wd/hub${concretePath}`,
        );
      }
    }
  });

  it('should enforce expected required payload parameters on key W3C endpoints', function () {
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/url'].POST.payloadParams.required, ['url']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/element'].POST.payloadParams.required, ['using', 'value']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/element/:elementId/value'].POST.payloadParams.required, ['text']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/execute/sync'].POST.payloadParams.required, ['script', 'args']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/execute/async'].POST.payloadParams.required, ['script', 'args']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/actions'].POST.payloadParams.required, ['actions']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/cookie'].POST.payloadParams.required, ['cookie']);
    assert.deepEqual(W3C_ROUTES['/session/:sessionId/alert/text'].POST.payloadParams.required, ['text']);
  });
});
