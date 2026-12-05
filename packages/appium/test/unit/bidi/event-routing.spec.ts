import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {classifyBidiEvent, declaredEvents} from '../../../lib/bidi/event-routing.js';

describe('event-routing', function () {
  describe('classifyBidiEvent', function () {
    const declared = [
      'appium:clock.currentTime',
      'log.entryAdded',
      'myplugin.foo',
      'network.customEvent',
      'bluetooth.requestDevicePromptUpdated',
    ];
    const table: [string, string][] = [
      ['log.entryAdded', 'both'],
      ['log', 'both'],
      ['appium:clock.currentTime', 'local'],
      ['appium:clock', 'local'],
      ['appium:undeclared.event', 'local'],
      ['appium.contextUpdated', 'upstream'],
      ['myplugin.foo', 'local'],
      ['myplugin', 'local'],
      ['network.customEvent', 'both'],
      ['network', 'both'],
      ['bluetooth.requestDevicePromptUpdated', 'both'],
      ['bluetooth', 'both'],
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

    it('should treat the events with the vendor prefix of Appium as local without a declaration', function () {
      assert.equal(classifyBidiEvent('appium:xcuitest.contextUpdated'), 'local');
    });

    it('should route an event that nobody declares upstream', function () {
      assert.equal(classifyBidiEvent('log.entryAdded'), 'upstream');
      assert.equal(classifyBidiEvent('log'), 'upstream');
    });

    it('should not match a module by a prefix of its name', function () {
      assert.equal(classifyBidiEvent('lo', declared), 'upstream');
      assert.equal(classifyBidiEvent('myplug', declared), 'upstream');
    });
  });

  describe('declaredEvents', function () {
    it('should collect the names of the events of all extensions', function () {
      class First {
        static newBidiEvents = {'a:b': {c: {}}};
      }
      class Second {
        static newBidiEvents = {'d:e': {f: {}, g: {params: {required: ['x']}}}, log: {entryAdded: {}}};
      }
      assert.deepEqual(declaredEvents([new First(), new Second()]), ['a:b.c', 'd:e.f', 'd:e.g', 'log.entryAdded']);
    });

    it('should ignore extensions without a valid declaration', function () {
      class Without {}
      class NotAMap {
        static newBidiEvents = 'a:b.c';
      }
      class BadModule {
        static newBidiEvents = {'a:b': ['c'], 'd:e': null, 'f:g': {h: {}}};
      }
      assert.deepEqual(declaredEvents([new Without(), new NotAMap(), new BadModule(), {}, Object.create(null)]), [
        'f:g.h',
      ]);
    });
  });
});
