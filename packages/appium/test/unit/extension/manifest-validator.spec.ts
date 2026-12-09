import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {manifestValidator} from '../../../lib/extension/manifest/validator.js';
import type {ErrorObject} from '../../../lib/schema/ajv.js';

const VERSION_ERR =
  'Invalid or missing `version` field in my `package.json` and/or `extensions.yaml` (must be a string)';
const PKG_NAME_ERR = 'Invalid or missing `name` field in my `package.json` and/or `extensions.yaml` (must be a string)';
const MAIN_CLASS_ERR =
  'Invalid or missing `appium.mainClass` field in my `package.json` and/or `mainClass` field in `extensions.yaml` (must be a string)';
const PLATFORM_NAMES_ERR = 'Missing or incorrect supported platformNames list.';
const AUTOMATION_NAME_ERR = 'Missing or incorrect automationName';

describe('manifestValidator', function () {
  describe('validateManifestEnvelope()', function () {
    for (const data of [
      {drivers: {}, plugins: {}},
      {drivers: {}, plugins: {}, schemaRev: 4, extra: true},
    ]) {
      it(`should accept ${JSON.stringify(data)}`, function () {
        assert.deepEqual(manifestValidator.validateManifestEnvelope(data), {valid: true, errors: []});
      });
    }

    it('should report every missing top-level section', function () {
      const {valid, errors} = manifestValidator.validateManifestEnvelope({});
      assert.equal(valid, false);
      assert.deepEqual(
        errors.map(({keyword, params}) => [keyword, params.missingProperty]),
        [
          ['required', 'drivers'],
          ['required', 'plugins'],
        ],
      );
    });

    it('should reject sections and schemaRev of the wrong type', function () {
      const {valid, errors} = manifestValidator.validateManifestEnvelope({
        drivers: [],
        plugins: 'x',
        schemaRev: 1.5,
      });
      assert.equal(valid, false);
      assert.deepEqual(
        errors.map(({instancePath, keyword}) => [instancePath, keyword]),
        [
          ['/drivers', 'type'],
          ['/plugins', 'type'],
          ['/schemaRev', 'type'],
        ],
      );
    });

    for (const data of [null, 'drivers: {}', []]) {
      it(`should reject a ${JSON.stringify(data)} document`, function () {
        const {valid, errors} = manifestValidator.validateManifestEnvelope(data);
        assert.equal(valid, false);
        assert.deepEqual(
          errors.map(({instancePath, keyword}) => [instancePath, keyword]),
          [['', 'type']],
        );
      });
    }
  });

  describe('describeValidationErrors()', function () {
    it('should join messages and fall back to the keyword and path', function () {
      const errors = [
        {keyword: 'required', instancePath: '', message: "must have required property 'drivers'"},
        {keyword: 'type', instancePath: '/plugins'},
        {keyword: 'type', instancePath: ''},
      ] as ErrorObject[];
      assert.equal(
        manifestValidator.describeValidationErrors(errors),
        `must have required property 'drivers'; type error at "/plugins"; type error at "/"`,
      );
    });
  });

  describe('getCommonManifestProblems()', function () {
    it('should return no problems for a valid entry', function () {
      assert.deepEqual(
        manifestValidator.getCommonManifestProblems({version: '1.0.0', pkgName: 'pkg', mainClass: 'Main', other: 1}),
        [],
      );
    });

    it('should report fields of the wrong type with their values', function () {
      assert.deepEqual(manifestValidator.getCommonManifestProblems({version: 1, pkgName: 'pkg', mainClass: ['Main']}), [
        {err: VERSION_ERR, val: 1},
        {err: MAIN_CLASS_ERR, val: ['Main']},
      ]);
    });

    it('should report missing and mistyped fields together', function () {
      assert.deepEqual(manifestValidator.getCommonManifestProblems({pkgName: null}), [
        {err: VERSION_ERR, val: undefined},
        {err: PKG_NAME_ERR, val: null},
        {err: MAIN_CLASS_ERR, val: undefined},
      ]);
    });

    for (const entry of [undefined, null, 42, ['version']]) {
      it(`should report every field for a ${JSON.stringify(entry)} entry`, function () {
        assert.deepEqual(manifestValidator.getCommonManifestProblems(entry), [
          {err: VERSION_ERR, val: undefined},
          {err: PKG_NAME_ERR, val: undefined},
          {err: MAIN_CLASS_ERR, val: undefined},
        ]);
      });
    }
  });

  describe('getDriverManifestProblems()', function () {
    it('should return no problems for a valid entry', function () {
      assert.deepEqual(
        manifestValidator.getDriverManifestProblems({automationName: 'Fake', platformNames: ['iOS', 'Android']}),
        [],
      );
    });

    for (const entry of [undefined, null, 42, ['iOS']]) {
      it(`should report both fields for a ${JSON.stringify(entry)} entry`, function () {
        assert.deepEqual(manifestValidator.getDriverManifestProblems(entry), [
          {err: PLATFORM_NAMES_ERR, val: undefined},
          {err: AUTOMATION_NAME_ERR, val: undefined},
        ]);
      });
    }

    it('should report both fields as missing for an empty object', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({}), [
        {err: PLATFORM_NAMES_ERR, val: undefined},
        {err: AUTOMATION_NAME_ERR, val: undefined},
      ]);
    });

    it('should report a missing platformNames list alone', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({automationName: 'Fake'}), [
        {err: PLATFORM_NAMES_ERR, val: undefined},
      ]);
    });

    it('should report a missing automationName alone', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({platformNames: ['iOS']}), [
        {err: AUTOMATION_NAME_ERR, val: undefined},
      ]);
    });

    it('should report each incorrectly formatted platform name', function () {
      assert.deepEqual(
        manifestValidator.getDriverManifestProblems({automationName: 'Fake', platformNames: [1, 'iOS', null]}),
        [
          {err: 'Incorrectly formatted platformName.', val: 1},
          {err: 'Incorrectly formatted platformName.', val: null},
        ],
      );
    });

    it('should report a non-string automationName with its value', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({automationName: 7, platformNames: ['iOS']}), [
        {err: AUTOMATION_NAME_ERR, val: 7},
      ]);
    });

    it('should report an empty platformNames list before an automationName problem', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({automationName: false, platformNames: []}), [
        {err: 'Empty platformNames list.', val: []},
        {err: AUTOMATION_NAME_ERR, val: false},
      ]);
    });

    it('should report a mistyped platformNames list before an automationName problem', function () {
      assert.deepEqual(manifestValidator.getDriverManifestProblems({automationName: false, platformNames: 'iOS'}), [
        {err: PLATFORM_NAMES_ERR, val: 'iOS'},
        {err: AUTOMATION_NAME_ERR, val: false},
      ]);
    });
  });
});
