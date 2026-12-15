import assert from 'node:assert/strict';
import {afterEach, describe, it, mock} from 'node:test';

import {doctor as doctorUtils} from '@appium/support';
import type {AppiumLogger, DoctorCheckResult, IDoctorCheck} from '@appium/types';

import {Doctor, EXIT_CODE} from '../../lib/doctor/doctor.js';

const {ok, nok, nokOptional, FixSkippedError} = doctorUtils;

interface FakeCheckOpts {
  /** Results returned by consecutive `diagnose()` calls; the last one repeats. */
  results: DoctorCheckResult[];
  autofix?: boolean;
  optional?: boolean;
  fix?: () => Promise<string | null>;
  log?: AppiumLogger;
}

type FakeCheck = IDoctorCheck & {diagnoseCalls: number; fixCalls: number};

function createCheck({results, autofix = false, optional = false, fix, log}: FakeCheckOpts): FakeCheck {
  const check: FakeCheck = {
    log: log as AppiumLogger,
    diagnoseCalls: 0,
    fixCalls: 0,
    async diagnose() {
      return results[Math.min(check.diagnoseCalls++, results.length - 1)];
    },
    async fix() {
      check.fixCalls++;
      return fix ? await fix() : null;
    },
    hasAutofix: () => autofix,
    isOptional: () => optional,
  };
  return check;
}

/**
 * Creates a doctor and captures what it logs. The doctor hands its own logger to checks that have
 * none, so the logger is reached through a check instead of the private field.
 */
function createDoctor(checks: FakeCheck[]): {doctor: Doctor; infos: string[]; warnings: string[]} {
  const doctor = new Doctor(checks);
  const infos: string[] = [];
  const warnings: string[] = [];
  mock.method(checks[0].log, 'info', (msg: string) => void infos.push(msg));
  mock.method(checks[0].log, 'warn', (msg: string) => void warnings.push(msg));
  return {doctor, infos, warnings};
}

describe('Doctor', function () {
  afterEach(function () {
    mock.restoreAll();
  });

  it('should give one shared logger to the checks without one', function () {
    const ownLog = {} as AppiumLogger;
    const withLog = createCheck({results: [ok('a')], log: ownLog});
    const withoutLogA = createCheck({results: [ok('b')]});
    const withoutLogB = createCheck({results: [ok('c')]});
    new Doctor([withLog, withoutLogA, withoutLogB]);

    assert.equal(withLog.log, ownLog);
    assert.ok(withoutLogA.log);
    assert.equal(withoutLogA.log, withoutLogB.log);
  });

  it('should succeed without fixing anything when every check passes', async function () {
    const check = createCheck({results: [ok('all good')], autofix: true});
    const {doctor, infos, warnings} = createDoctor([check]);

    assert.equal(await doctor.run(), EXIT_CODE.SUCCESS);
    assert.equal(check.fixCalls, 0);
    assert.deepEqual(warnings, []);
    assert.ok(infos.includes('### Diagnostic completed, 0 required fixes needed, 0 optional fixes possible. ###'));
  });

  it('should count required and optional issues by the check, not by the result', async function () {
    // `issuesRequiredToFix`/`issuesOptionalToFix` only look at `check.isOptional()`;
    // the `optional` flag of a result only changes the color of the logged message
    const {doctor, infos} = createDoctor([
      createCheck({results: [nok('required')]}),
      createCheck({results: [nok('flagged optional by the check')], optional: true}),
      createCheck({results: [nokOptional('optional result of a required check')]}),
    ]);

    await doctor.run();
    assert.ok(infos.includes('### Diagnostic completed, 2 required fixes needed, 1 optional fix possible. ###'));
  });

  describe('manual fixes', function () {
    it('should report unique manual instructions and skip auto fixes when a required issue remains', async function () {
      const manualA = createCheck({results: [nok('a')], fix: async () => 'Install the thing'});
      const manualB = createCheck({results: [nok('b')], fix: async () => 'Install the thing'});
      const failing = createCheck({
        results: [nok('c')],
        fix: async () => {
          throw new Error('Cannot tell how to fix c');
        },
      });
      const silent = createCheck({results: [nok('d')], fix: async () => null});
      const autofixable = createCheck({results: [nok('e')], autofix: true});
      const {doctor, warnings} = createDoctor([manualA, manualB, failing, silent, autofixable]);

      assert.equal(await doctor.run(), EXIT_CODE.HAS_MAJOR_ISSUES);
      assert.equal(silent.fixCalls, 1);
      assert.equal(autofixable.fixCalls, 0);
      assert.deepEqual(
        warnings.filter((w) => w.includes('Install the thing') || w.includes('Cannot tell how to fix c')),
        [' ➜ Install the thing', ' ➜ Cannot tell how to fix c'],
      );
    });

    it('should succeed when only optional manual issues remain', async function () {
      const optional = createCheck({results: [nok('opt')], optional: true, fix: async () => 'Maybe install it'});
      const {doctor, infos, warnings} = createDoctor([optional]);

      assert.equal(await doctor.run(), EXIT_CODE.SUCCESS);
      assert.equal(optional.fixCalls, 1);
      assert.ok(infos.includes('### Optional Manual Fixes ###'));
      assert.ok(!infos.includes('### Manual Fixes Needed ###'));
      assert.ok(warnings.includes(' ➜ Maybe install it'));
    });
  });

  describe('automatic fixes', function () {
    it('should succeed when the fix resolves the issue', async function () {
      const check = createCheck({results: [nok('broken'), ok('fixed')], autofix: true});
      const {doctor} = createDoctor([check]);

      assert.equal(await doctor.run(), EXIT_CODE.SUCCESS);
      assert.equal(check.fixCalls, 1);
      assert.equal(check.diagnoseCalls, 2);
    });

    it('should fail when the issue remains after the fix', async function () {
      const check = createCheck({results: [nok('broken'), nok('still broken')], autofix: true});
      const {doctor} = createDoctor([check]);

      assert.equal(await doctor.run(), EXIT_CODE.HAS_MAJOR_ISSUES);
      assert.equal(check.diagnoseCalls, 2);
    });

    it('should fail without rediagnosing when the fix is skipped', async function () {
      const check = createCheck({
        results: [nok('broken'), ok('fixed')],
        autofix: true,
        fix: async () => {
          throw new FixSkippedError();
        },
      });
      const {doctor, warnings} = createDoctor([check]);

      assert.equal(await doctor.run(), EXIT_CODE.HAS_MAJOR_ISSUES);
      assert.equal(check.diagnoseCalls, 1);
      // only the diagnosis is a warning; a skipped fix is not reported as an error
      assert.equal(warnings.length, 1);
    });

    it('should log the error without its trailing newline and fail when the fix throws', async function () {
      const check = createCheck({
        results: [nok('broken'), ok('fixed')],
        autofix: true,
        fix: async () => {
          throw new Error('permission denied\n');
        },
      });
      const {doctor, warnings} = createDoctor([check]);

      assert.equal(await doctor.run(), EXIT_CODE.HAS_MAJOR_ISSUES);
      assert.equal(check.diagnoseCalls, 1);
      assert.ok(warnings.includes('permission denied'));
    });

    it('should auto fix optional issues too', async function () {
      const check = createCheck({results: [nok('broken'), ok('fixed')], autofix: true, optional: true});
      const {doctor} = createDoctor([check]);

      assert.equal(await doctor.run(), EXIT_CODE.SUCCESS);
      assert.equal(check.fixCalls, 1);
    });
  });

  it('should forget issues found by a previous run', async function () {
    const check = createCheck({results: [nok('broken'), ok('fine')]});
    const {doctor} = createDoctor([check]);

    assert.equal(await doctor.run(), EXIT_CODE.HAS_MAJOR_ISSUES);
    assert.equal(await doctor.run(), EXIT_CODE.SUCCESS);
  });
});
