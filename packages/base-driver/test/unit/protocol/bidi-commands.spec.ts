import assert from 'node:assert/strict';
import {describe, it, snapshot} from 'node:test';
import type {TestContext} from 'node:test';

import {BIDI_COMMANDS} from '../../../lib/protocol/index.js';
import {resolveSourceSnapshotPath} from '../../helpers.js';

snapshot.setResolveSnapshotPath(resolveSourceSnapshotPath);

describe('BiDi commands', function () {
  describe('ensure protocol consistency', function () {
    it('should not change protocol between patch versions', function (t: TestContext) {
      // Update the snapshot (`--test-update-snapshots`) only when an intentional
      // bidi module/command/param change is made; review the diff before committing it.
      t.assert.snapshot(BIDI_COMMANDS);
    });
  });

  describe('command definitions structure', function () {
    it('should register all standard WebDriver BiDi modules', function () {
      assert.deepEqual(Object.keys(BIDI_COMMANDS).sort(), [
        'browser',
        'browsingContext',
        'emulation',
        'input',
        'network',
        'script',
        'session',
        'storage',
        'webExtension',
      ]);
    });

    it('should declare non-empty unique command handlers and disjoint required/optional params', function () {
      const seenHandlers = new Map<string, string>();
      for (const [domain, commands] of Object.entries(BIDI_COMMANDS)) {
        const entries = Object.entries(commands);
        assert.ok(entries.length > 0, `BiDi module ${domain} should define at least one command`);

        for (const [methodName, spec] of entries) {
          const fullName = `${domain}.${methodName}`;
          assert.equal(typeof spec.command, 'string', `${fullName} must declare a string command`);
          assert.ok(spec.command.length > 0, `${fullName} must declare a non-empty command`);
          assert.ok(
            !seenHandlers.has(spec.command),
            `Duplicate BiDi handler '${spec.command}' for ${fullName} and ${seenHandlers.get(spec.command)}`,
          );
          seenHandlers.set(spec.command, fullName);

          if ('params' in spec && spec.params) {
            const required = 'required' in spec.params && spec.params.required ? [...spec.params.required] : [];
            const optional = 'optional' in spec.params && spec.params.optional ? [...spec.params.optional] : [];
            assert.equal(new Set(required).size, required.length, `Duplicate required params in ${fullName}`);
            assert.equal(new Set(optional).size, optional.length, `Duplicate optional params in ${fullName}`);
            const overlap = required.filter((p) => optional.includes(p));
            assert.deepEqual(overlap, [], `Overlapping required/optional params in ${fullName}`);
          }
        }
      }
    });
  });
});
