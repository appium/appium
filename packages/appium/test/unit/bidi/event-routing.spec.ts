import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {classifyBidiEvent, declaredEvents} from '../../../lib/bidi/event-routing.js';

describe('event-routing', function () {
  describe('classifyBidiEvent', function () {
    const declared = ['appium:clock.currentTime', 'myplugin.foo', 'network.customEvent'];
    const table: [string, string][] = [
      ['log.entryAdded', 'both'],
      ['log', 'both'],
      ['appium:clock.currentTime', 'local'],
      ['appium:clock', 'local'],
      ['appium:undeclared.event', 'local'],
      ['appium.contextUpdated', 'local'],
      ['myplugin.foo', 'local'],
      ['myplugin', 'local'],
      ['network.customEvent', 'both'],
      ['network', 'both'],
      ['network.beforeRequestSent', 'upstream'],
      ['browsingContext.load', 'upstream'],
      ['goog:cdp.Network.requestWillBeSent', 'upstream'],
      ['goog:cdp', 'upstream'],
      ['undeclared.event', 'upstream'],
    ];
    for (const [name, route] of table) {
      it(`should route ${name} to ${route}`, function () {
        assert.equal(classifyBidiEvent(name, declared), route);
      });
    }

    it('should treat a convention event as local without any declaration', function () {
      assert.equal(classifyBidiEvent('appium:mediaStream.started'), 'local');
      assert.equal(classifyBidiEvent('log.entryAdded'), 'both');
    });

    it('should not match a module by a prefix of its name', function () {
      assert.equal(classifyBidiEvent('lo', declared), 'upstream');
      assert.equal(classifyBidiEvent('myplug', declared), 'upstream');
    });
  });

  describe('declaredEvents', function () {
    it('should collect the names of all extensions', function () {
      assert.deepEqual(declaredEvents([{bidiEventNames: ['a:b.c']}, {bidiEventNames: ['d:e.f', 'd:e.g']}]), [
        'a:b.c',
        'd:e.f',
        'd:e.g',
      ]);
    });

    it('should ignore extensions without a valid declaration', function () {
      assert.deepEqual(
        declaredEvents([{}, {bidiEventNames: null}, {bidiEventNames: 'a:b.c'}, {bidiEventNames: ['a:b.c', 1, null]}]),
        ['a:b.c'],
      );
    });
  });
});
