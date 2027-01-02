import assert from 'node:assert/strict';
import {beforeEach, describe, it, mock} from 'node:test';

import type {Capabilities, Constraint, Constraints, InitialOpts, W3CCapabilities} from '@appium/types';
import {BASE_DESIRED_CAP_CONSTRAINTS} from '@appium/types';

import {
  APPIUM_VENDOR_PREFIX,
  diagnoseCaps,
  findNonPrefixedCaps,
  getMergedConstraints,
  isStandardCap,
  mergeCaps,
  parseCaps,
  PREFIXED_APPIUM_OPTS_CAP,
  processCapabilities,
  promoteAppiumOptions,
  stripAppiumPrefixes,
  STANDARD_CAPS,
  validateCaps,
} from '../../../lib/basedriver/capabilities.js';
import {BaseDriver} from '../../../lib/basedriver/driver.js';
import {validator} from '../../../lib/basedriver/validation.js';
import {isW3cCaps} from '../../../lib/helpers/capabilities.js';
import {log} from '../../../lib/helpers/logger.js';
import * as baseDriverExports from '../../../lib/index.js';
import {errors} from '../../../lib/protocol/errors.js';

/** W3C caps argument for parseCaps, processCapabilities, findNonPrefixedCaps, promoteAppiumOptions */
type TestW3CCaps = W3CCapabilities<Constraints>;

describe('caps', function () {
  describe('standard capability names', function () {
    it('should recognize only the exact spelling of each standard name', function () {
      for (const key of STANDARD_CAPS) {
        assert.equal(isStandardCap(key), true);
        assert.equal(isStandardCap(key.toUpperCase()), false);
      }
    });

    for (const key of ['PlatformName', 'platformname', 'BrowserName', 'TIMEOUTS']) {
      for (const location of ['alwaysMatch', 'firstMatch']) {
        it(`should reject ${key} in ${location} as an unprefixed non-standard capability`, function () {
          const caps = location === 'alwaysMatch' ? {alwaysMatch: {[key]: 'value'}} : {firstMatch: [{[key]: 'value'}]};
          assert.throws(() => processCapabilities(caps as TestW3CCaps), /should have a vendor prefix/);
        });
      }
    }

    it('should preserve standard values and extension names with mixed casing', function () {
      assert.deepStrictEqual(
        processCapabilities({
          alwaysMatch: {
            platformName: 'aNdRoId',
            browserName: 'Chrome',
            'appium:automationName': 'UIAutomator2',
            'appium:PlatformName': 'custom',
            'vendor:MixedCase': true,
          },
        } as TestW3CCaps),
        {
          platformName: 'aNdRoId',
          browserName: 'Chrome',
          automationName: 'UIAutomator2',
          PlatformName: 'custom',
          'vendor:MixedCase': true,
        },
      );
    });
  });

  describe('null capability values', function () {
    for (const [alwaysMatch, firstMatch] of [
      [{browserName: null}, {browserName: 'chrome'}],
      [{browserName: 'chrome'}, {browserName: null}],
      [{'appium:custom': null}, {'appium:custom': 'value'}],
      [{'appium:custom': 'value'}, {'appium:custom': null}],
    ]) {
      it(`should omit null before merging ${JSON.stringify(alwaysMatch)} and ${JSON.stringify(firstMatch)}`, function () {
        const caps = {alwaysMatch, firstMatch: [firstMatch]} as unknown as TestW3CCaps;
        const original = structuredClone(caps);
        const expected = 'browserName' in alwaysMatch ? {browserName: 'chrome'} : {custom: 'value'};
        assert.deepStrictEqual(processCapabilities(caps), expected);
        assert.deepStrictEqual(caps, original);
      });
    }

    it('should omit unknown null capabilities before checking vendor prefixes', function () {
      assert.deepStrictEqual(
        processCapabilities({alwaysMatch: {unknown: null}, firstMatch: [{other: null}]} as unknown as TestW3CCaps),
        {},
      );
    });

    it('should preserve nested nulls and non-null falsy values', function () {
      const caps = {timeouts: {script: null}, 'appium:enabled': false, 'appium:count': 0, 'appium:text': ''};
      assert.deepStrictEqual(processCapabilities({alwaysMatch: caps}), {
        timeouts: {script: null},
        enabled: false,
        count: 0,
        text: '',
      });
    });

    it('should allow a required capability in firstMatch when alwaysMatch supplies null', function () {
      assert.deepStrictEqual(
        processCapabilities(
          {alwaysMatch: {platformName: null}, firstMatch: [{platformName: 'Android'}]} as unknown as TestW3CCaps,
          {platformName: {presence: true, isString: true}},
        ),
        {platformName: 'Android'},
      );
    });

    it('should return validated capabilities without null values', function () {
      assert.deepStrictEqual(validateCaps({browserName: null, timeouts: {script: null}} as any), {
        timeouts: {script: null},
      });
    });

    it('should still reject duplicate non-null capabilities', function () {
      assert.throws(
        () => processCapabilities({alwaysMatch: {browserName: 'chrome'}, firstMatch: [{browserName: 'chrome'}]}),
        /should not exist on both/,
      );
    });
  });

  // Tests based on: https://www.w3.org/TR/webdriver/#dfn-validate-caps
  describe('#validateCaps', function () {
    it('returns invalid argument error if "capability" is not a JSON object (1)', function () {
      for (const arg of [undefined, null, 1, true, 'string']) {
        assert.throws(() => validateCaps(arg as any), /must be a JSON object/);
      }
    });

    it('returns result {} by default if caps is empty object and no constraints provided (2)', function () {
      assert.deepStrictEqual(validateCaps({}), {});
    });

    describe('throws errors if constraints are not met', function () {
      it('returns invalid argument error if "present" constraint not met on property', function () {
        assert.throws(
          () => validateCaps({} as Capabilities<{foo: {presence: true}}>, {foo: {presence: true}}),
          /'foo' is required/,
        );
      });

      it('returns the capability that was passed in if "skipPresenceConstraint" is false', function () {
        assert.deepStrictEqual(
          validateCaps(
            {} as Capabilities<{foo: {presence: true}}>,
            {foo: {presence: true}},
            {skipPresenceConstraint: true},
          ),
          {},
        );
      });

      it('returns invalid argument error if "isString" constraint not met on property', function () {
        assert.throws(
          () =>
            validateCaps({foo: 1} as unknown as Capabilities<{foo: {isString: true}}>, {
              foo: {isString: true},
            }),
          /'foo' must be of type string/,
        );
      });

      it('returns invalid argument error if "isNumber" constraint not met on property', function () {
        assert.throws(
          () =>
            validateCaps({foo: 'bar'} as unknown as Capabilities<{foo: {isNumber: true}}>, {
              foo: {isNumber: true},
            }),
          /'foo' must be of type number/,
        );
      });

      it('returns invalid argument error if "isBoolean" constraint not met on property', function () {
        assert.throws(
          () =>
            validateCaps({foo: 'bar'} as unknown as Capabilities<{foo: {isBoolean: true}}>, {
              foo: {isBoolean: true},
            }),
          /'foo' must be of type boolean/,
        );
      });

      it('returns invalid argument error if "inclusion" constraint not met on property', function () {
        assert.throws(
          () => validateCaps({foo: '3'}, {foo: {inclusionCaseInsensitive: ['1', '2']}}),
          /'foo' must be contained/,
        );
      });

      it('returns invalid argument error if "inclusionCaseInsensitive" constraint not met on property', function () {
        assert.throws(() => validateCaps({foo: 'a'}, {foo: {inclusion: ['A', 'B', 'C']}}), /'foo' must be contained/);
      });
    });

    it('should not throw errors if constraints are met', function () {
      const caps = {
        number: 1,
        string: 'string',
        present: 'present',
        extra: 'extra',
      };

      const constraints = {
        number: {isNumber: true},
        string: {isString: true},
        present: {presence: true},
        notPresent: {presence: false},
      };

      assert.deepStrictEqual(validateCaps(caps as unknown as Capabilities<typeof constraints>, constraints), caps);
    });

    describe('presence constraint', function () {
      const validatePresence = (foo: unknown, presence: Constraint['presence']) =>
        validateCaps({foo} as any, {foo: {presence}});

      for (const value of [0, 8080, false, true]) {
        it(`should accept ${value} as a value of a required capability`, function () {
          assert.deepStrictEqual(validatePresence(value, true), {foo: value});
        });
      }

      it('should accept an empty value of a required capability if allowEmpty is true', function () {
        assert.deepStrictEqual(validatePresence('', {allowEmpty: true}), {foo: ''});
      });

      for (const value of [8080, true, '', [], {}]) {
        it(`should accept ${JSON.stringify(value)} if presence is false`, function () {
          assert.deepStrictEqual(validatePresence(value, false), {foo: value});
        });
      }
    });
  });

  // Tests based on: https://www.w3.org/TR/webdriver/#dfn-merging-caps
  describe('#mergeCaps', function () {
    it('returns a result that is {} by default (1)', function () {
      assert.deepStrictEqual(mergeCaps(), {});
    });

    it('returns a result that matches primary by default (2, 3)', function () {
      assert.deepStrictEqual(mergeCaps({hello: 'world'}), {hello: 'world'});
    });

    it('returns invalid argument error if primary and secondary have matching properties (4)', function () {
      assert.throws(
        () => mergeCaps({hello: 'world'}, {hello: 'whirl'}),
        /property 'hello' should not exist on both primary [\w\W]* and secondary [\w\W]*/,
      );
    });

    it('returns a result with keys from primary and secondary together', function () {
      const primary = {
        a: 'a',
        b: 'b',
      };
      const secondary = {
        c: 'c',
        d: 'd',
      };
      assert.deepStrictEqual(mergeCaps(primary, secondary), {
        a: 'a',
        b: 'b',
        c: 'c',
        d: 'd',
      });
    });
  });

  // Tests based on: https://www.w3.org/TR/webdriver/#processing-capabilities
  describe('#parseCaps', function () {
    let caps: Record<string, any>;

    beforeEach(function () {
      caps = {};
    });

    it('should return invalid argument if no caps object provided', function () {
      assert.throws(() => (parseCaps as any)(), /must be a JSON object/);
    });

    it('sets "requiredCaps" to property named "alwaysMatch" (2)', function () {
      caps.alwaysMatch = {'appium:hello': 'world'};
      assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).requiredCaps, caps.alwaysMatch);
    });

    it('sets "requiredCaps" to empty JSON object if "alwaysMatch" is not an object (2.1)', function () {
      assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).requiredCaps, {});
    });

    it('returns invalid argument error if "requiredCaps" don\'t match "constraints" (2.2)', function () {
      caps.alwaysMatch = {'appium:foo': 1};
      assert.throws(() => parseCaps(caps as TestW3CCaps, {foo: {isString: true}}), /'foo' must be of type string/);
    });

    it('sets "allFirstMatchCaps" to property named "firstMatch" (3)', function () {
      assert.deepStrictEqual((parseCaps as any)({}, [{}]).allFirstMatchCaps, [{}]);
    });

    it('sets "allFirstMatchCaps" to [{}] if "firstMatch" is undefined (3.1)', function () {
      assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).allFirstMatchCaps, [{}]);
    });

    it('returns invalid argument error if "firstMatch" is not a non-empty array and is not undefined (3.2)', function () {
      for (const arg of [null, 1, true, 'string', []]) {
        caps.firstMatch = arg;
        assert.throws(() => parseCaps(caps as TestW3CCaps), /must be a non-empty JSON array or undefined/);
      }
    });

    it('has "validatedFirstMatchCaps" property that is empty by default if no valid firstMatch caps were found (4)', function () {
      assert.deepStrictEqual(
        parseCaps(caps as TestW3CCaps, {
          foo: {presence: true},
        }).validatedFirstMatchCaps,
        [],
      );
    });

    describe('returns a "validatedFirstMatchCaps" array (5)', function () {
      it('that equals "firstMatch" if firstMatch is one empty object and there are no constraints', function () {
        caps.firstMatch = [{}];
        assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).validatedFirstMatchCaps, caps.firstMatch);
      });

      it('returns "null" matchedCaps if nothing matches', function () {
        caps.firstMatch = [{}];
        assert.strictEqual(parseCaps(caps as TestW3CCaps, {foo: {presence: true}}).matchedCaps, null);
      });

      it(`should return capabilities if presence constraint is matched in at least one of the 'firstMatch' capabilities objects`, function () {
        caps.alwaysMatch = {
          'appium:foo': 'bar',
        };
        caps.firstMatch = [
          {
            'appium:hello': 'world',
          },
          {
            'appium:goodbye': 'world',
          },
        ];
        assert.deepStrictEqual(
          parseCaps(caps as TestW3CCaps, {
            goodbye: {presence: true},
          }).matchedCaps,
          {
            foo: 'bar',
            goodbye: 'world',
          },
        );
      });

      it(`throws invalid argument if presence constraint is not met on any capabilities`, function () {
        caps.alwaysMatch = {
          'appium:foo': 'bar',
        };
        caps.firstMatch = [
          {
            'appium:hello': 'world',
          },
          {
            'appium:goodbye': 'world',
          },
        ];
        assert.strictEqual(parseCaps(caps as TestW3CCaps, {someAttribute: {presence: true}}).matchedCaps, null);
      });

      it('that equals firstMatch if firstMatch contains two objects that pass the provided constraints', function () {
        caps.firstMatch = [{'appium:foo': 'bar1'}, {'appium:foo': 'bar2'}];

        const constraints = {
          foo: {
            presence: true,
            isString: true,
          },
        };

        assert.deepStrictEqual(
          parseCaps(caps as TestW3CCaps, constraints).validatedFirstMatchCaps,
          caps.firstMatch.map((c: any) => stripAppiumPrefixes(c)),
        );
      });

      it('returns no vendor prefix error if the firstMatch[2] does not have it because of no bject', function () {
        caps.alwaysMatch = {};
        caps.firstMatch = [{'appium:foo': 'bar'}, 'foo'];
        assert.throws(
          () => parseCaps(caps as TestW3CCaps, {}),
          /All non-standard capabilities should have a vendor prefix/,
        );
      });
    });

    describe('returns a matchedCaps object (6)', function () {
      beforeEach(function () {
        caps.alwaysMatch = {'appium:hello': 'world'};
      });

      it('which is same as alwaysMatch if firstMatch array is not provided', function () {
        assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).matchedCaps, {hello: 'world'});
      });

      it('merges caps together', function () {
        caps.firstMatch = [{'appium:foo': 'bar'}];
        assert.deepStrictEqual(parseCaps(caps as TestW3CCaps).matchedCaps, {
          hello: 'world',
          foo: 'bar',
        });
      });

      it('rejects a duplicate instead of falling back to another candidate', function () {
        caps.firstMatch = [{'appium:hello': 'bar', 'appium:foo': 'foo'}, {'appium:foo': 'bar'}];
        assert.throws(() => parseCaps(caps as TestW3CCaps), errors.InvalidArgumentError);
      });
    });
  });

  describe('#processCaps', function () {
    for (const inclusion of ['inclusion', 'inclusionCaseInsensitive'] as const) {
      const constraints: Constraints = {
        platformName: {presence: true, isString: true, [inclusion]: ['Android']},
      };

      for (const unsupportedFirst of [false, true]) {
        it(`matches a supported platform with an unsupported candidate ${unsupportedFirst ? 'before' : 'after'} it (${inclusion})`, function () {
          const firstMatch = [{platformName: 'Android'}, {platformName: 'iOS'}];
          if (unsupportedFirst) {
            firstMatch.reverse();
          }
          const caps = {firstMatch};
          const originalCaps = structuredClone(caps);
          const originalConstraints = structuredClone(constraints);
          const parsed = parseCaps(caps, constraints);
          assert.deepStrictEqual(parsed.matchedCaps, {platformName: 'Android'});
          assert.deepStrictEqual(parsed.validatedFirstMatchCaps, [{platformName: 'Android'}]);
          assert.deepStrictEqual(caps, originalCaps);
          assert.deepStrictEqual(constraints, originalConstraints);
        });
      }

      it(`checks an alwaysMatch platform during matching (${inclusion})`, function () {
        assert.deepStrictEqual(
          processCapabilities({alwaysMatch: {platformName: 'Android'}, firstMatch: [{}]}, constraints),
          {platformName: 'Android'},
        );
        assert.equal(parseCaps({alwaysMatch: {platformName: 'iOS'}} as TestW3CCaps, constraints).matchedCaps, null);
      });

      it(`returns no match when every platform is unsupported (${inclusion})`, function () {
        const caps = {firstMatch: [{platformName: 'iOS'}, {platformName: 'Windows'}]};
        assert.equal(parseCaps(caps, constraints).matchedCaps, null);
        assert.throws(() => processCapabilities(caps, constraints), errors.InvalidArgumentError);
      });

      it(`still rejects duplicate keys in an unsupported candidate (${inclusion})`, function () {
        assert.throws(
          () =>
            processCapabilities(
              {
                alwaysMatch: {'appium:deviceName': 'device'},
                firstMatch: [{platformName: 'Android'}, {platformName: 'iOS', 'appium:deviceName': 'other'}],
              },
              constraints,
            ),
          /property 'deviceName' should not exist on both/,
        );
      });

      it(`validates candidate types before matching an unsupported alwaysMatch platform (${inclusion})`, function () {
        assert.throws(
          () =>
            processCapabilities(
              {alwaysMatch: {platformName: 'iOS'}, firstMatch: [{platformName: 42}]} as unknown as TestW3CCaps,
              constraints,
            ),
          /'platformName' must be of type string/,
        );
      });
    }

    for (const name of ['pageLoadStrategy', 'appium:unlockStrategy']) {
      it(`still rejects an invalid ${name} value in an unused candidate`, function () {
        const key = name.replace('appium:', '');
        assert.throws(
          () =>
            processCapabilities(
              {firstMatch: [{[name]: 'allowed'}, {[name]: 'invalid'}]},
              {[key]: {isString: true, inclusionCaseInsensitive: ['allowed']}},
            ),
          errors.InvalidArgumentError,
        );
      });
    }

    for (const invalidFirst of [false, true]) {
      it(`rejects an invalid candidate ${invalidFirst ? 'before' : 'after'} a valid candidate`, function () {
        const firstMatch = [{platformName: 'Android'}, {platformName: 42}];
        if (invalidFirst) {
          firstMatch.reverse();
        }
        assert.throws(
          () =>
            processCapabilities({firstMatch} as TestW3CCaps, {
              platformName: {isString: true, inclusionCaseInsensitive: ['Android']},
            }),
          {name: 'InvalidArgumentError', message: /'platformName' must be of type string/},
        );
      });
    }

    for (const shouldValidate of [true, false]) {
      it(`rejects a later duplicate even when the earlier candidate matches (validate=${shouldValidate})`, function () {
        assert.throws(
          () =>
            processCapabilities(
              {
                alwaysMatch: {platformName: 'Android'},
                firstMatch: [{}, {platformName: 'Android'}],
              },
              {},
              shouldValidate,
            ),
          {name: 'InvalidArgumentError', message: /should not exist on both/},
        );
      });
    }

    it('checks duplicates even in a candidate missing a required driver capability', function () {
      assert.throws(
        () =>
          processCapabilities(
            {
              alwaysMatch: {platformName: 'Android'},
              firstMatch: [{'appium:deviceName': 'device'}, {platformName: 'Android'}],
            },
            {platformName: {isString: true}, deviceName: {presence: true}},
          ),
        errors.InvalidArgumentError,
      );
    });

    it('validates all candidates before checking duplicate keys', function () {
      assert.throws(
        () =>
          processCapabilities(
            {
              alwaysMatch: {platformName: 'Android'},
              firstMatch: [{platformName: 'Android'}, {platformName: 42}],
            } as unknown as TestW3CCaps,
            {platformName: {isString: true}},
          ),
        /'platformName' must be of type string/,
      );
    });

    it('omits nulls in every candidate without changing input or first-match ordering', function () {
      const caps = {
        alwaysMatch: {platformName: 'Android'},
        firstMatch: [{browserName: 'chrome'}, {platformName: null, browserName: 'firefox'}],
      } as unknown as TestW3CCaps;
      const original = structuredClone(caps);
      assert.deepStrictEqual(processCapabilities(caps), {platformName: 'Android', browserName: 'chrome'});
      assert.deepStrictEqual(caps, original);
    });

    it('should return "alwaysMatch" if "firstMatch" and "constraints" were not provided', function () {
      assert.deepStrictEqual(processCapabilities({} as TestW3CCaps), {});
    });

    it('should return merged caps', function () {
      assert.deepStrictEqual(
        processCapabilities({
          alwaysMatch: {'appium:hello': 'world'},
          firstMatch: [{'appium:foo': 'bar'}],
        } as TestW3CCaps),
        {hello: 'world', foo: 'bar'},
      );
    });

    it('should strip out the "appium:" prefix for non-standard capabilities', function () {
      assert.deepStrictEqual(
        processCapabilities({
          alwaysMatch: {'appium:hello': 'world'},
          firstMatch: [{'appium:foo': 'bar'}],
        } as TestW3CCaps),
        {hello: 'world', foo: 'bar'},
      );
    });

    it('should still accept prefixed caps even if they are standard capabilities (https://www.w3.org/TR/webdriver/#dfn-table-of-standard-capabilities)', function () {
      assert.deepStrictEqual(
        processCapabilities({
          alwaysMatch: {'appium:platformName': 'Whatevz'},
          firstMatch: [{'appium:browserName': 'Anything'}],
        } as TestW3CCaps),
        {platformName: 'Whatevz', browserName: 'Anything'},
      );
    });

    it('should prefer standard caps that are non-prefixed to prefixed', function () {
      assert.deepStrictEqual(
        processCapabilities({
          alwaysMatch: {'appium:platformName': 'Foo', platformName: 'Bar'},
          firstMatch: [{'appium:browserName': 'FOO', browserName: 'BAR'}],
        } as unknown as TestW3CCaps),
        {platformName: 'Bar', browserName: 'BAR'},
      );
    });
    it('should throw exception if duplicates in alwaysMatch and firstMatch', function () {
      assert.throws(
        () =>
          processCapabilities({
            alwaysMatch: {platformName: 'Fake', 'appium:fakeCap': 'foobar'},
            firstMatch: [{'appium:platformName': 'bar'}],
          } as TestW3CCaps),
        /should not exist on both primary/,
      );
    });

    it('should not throw an exception if presence constraint is not met on a firstMatch capability', function () {
      const processedCaps = processCapabilities(
        {
          alwaysMatch: {platformName: 'Fake', 'appium:fakeCap': 'foobar'},
          firstMatch: [{'appium:foo': 'bar'}],
        } as TestW3CCaps,
        {
          platformName: {
            presence: true,
          },
          fakeCap: {
            presence: true,
          },
        } as any,
      );

      assert.strictEqual(processedCaps.platformName, 'Fake');
      assert.strictEqual((processedCaps as any).fakeCap, 'foobar');
      assert.strictEqual((processedCaps as any).foo, 'bar');
    });

    it('should throw an exception if no matching caps were found', function () {
      assert.throws(
        () =>
          processCapabilities(
            {
              alwaysMatch: {platformName: 'Fake', 'appium:fakeCap': 'foobar'},
              firstMatch: [{'appium:foo': 'bar'}],
            } as TestW3CCaps,
            {
              platformName: {
                presence: true,
              },
              fakeCap: {
                presence: true,
              },
              missingCap: {
                presence: true,
              },
            } as any,
          ),
        /'missingCap' is required/,
      );
    });

    describe('validate Appium constraints', function () {
      const constraints = {...BASE_DESIRED_CAP_CONSTRAINTS};
      const expectedMatchingCaps = {
        platformName: 'Fake',
        automationName: 'Fake',
        deviceName: 'Fake',
      };

      let matchingCaps: any;
      let caps: any;

      beforeEach(function () {
        matchingCaps = {
          platformName: 'Fake',
          'appium:automationName': 'Fake',
          'appium:deviceName': 'Fake',
        };
      });

      it('should validate when alwaysMatch has the proper caps', function () {
        caps = {
          alwaysMatch: matchingCaps,
          firstMatch: [{}],
        };
        assert.deepStrictEqual(processCapabilities(caps as TestW3CCaps, constraints), expectedMatchingCaps);
      });

      it('should validate when firstMatch[0] has the proper caps', function () {
        caps = {
          alwaysMatch: {},
          firstMatch: [matchingCaps],
        };
        assert.deepStrictEqual(processCapabilities(caps as TestW3CCaps, constraints), expectedMatchingCaps);
      });

      it('should validate when alwaysMatch and firstMatch[0] have the proper caps when merged together', function () {
        caps = {
          alwaysMatch: Object.fromEntries(Object.entries(matchingCaps).filter(([key]) => key !== 'appium:deviceName')),
          firstMatch: [{'appium:deviceName': 'Fake'}],
        };
        assert.deepStrictEqual(processCapabilities(caps as TestW3CCaps, constraints), expectedMatchingCaps);
      });

      it('should validate when automationName is omitted', function () {
        caps = {
          alwaysMatch: Object.fromEntries(
            Object.entries(matchingCaps).filter(([key]) => key !== 'appium:automationName'),
          ),
        };
        assert.deepStrictEqual(
          processCapabilities(caps as TestW3CCaps, constraints),
          Object.fromEntries(Object.entries(expectedMatchingCaps).filter(([key]) => key !== 'automationName')),
        );
      });

      it('should pass if first element in "firstMatch" does validate and second element does not', function () {
        caps = {
          alwaysMatch: {},
          firstMatch: [matchingCaps, {'appium:badCaps': 'badCaps'}],
        };
        assert.deepStrictEqual(processCapabilities(caps as TestW3CCaps, constraints), expectedMatchingCaps);
      });

      it('should pass if first element in "firstMatch" does not validate and second element does', function () {
        caps = {
          alwaysMatch: {},
          firstMatch: [{'appium:badCaps': 'badCaps'}, matchingCaps],
        };
        assert.deepStrictEqual(processCapabilities(caps as TestW3CCaps, constraints), expectedMatchingCaps);
      });

      it('should fail when bad parameters are passed in more than one firstMatch capability', function () {
        caps = {
          alwaysMatch: {},
          firstMatch: [
            {
              'appium:bad': 'params',
            },
            {
              'appium:more': 'bad-params',
            },
          ],
        };
        assert.throws(
          () => processCapabilities(caps as TestW3CCaps, constraints),
          /Could not find matching capabilities/,
        );
      });
    });
  });
  describe('.findNonPrefixedCaps', function () {
    it('should find alwaysMatch caps with no prefix', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {'non-standard': 'dummy'},
        } as unknown as TestW3CCaps),
        ['non-standard'],
      );
    });
    it('should not find a standard cap in alwaysMatch', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {platformName: 'Any'},
        } as unknown as TestW3CCaps),
        [],
      );
    });
    it('should find firstMatch caps with no prefix', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {},
          firstMatch: [{'non-standard': 'dummy'}],
        } as unknown as TestW3CCaps),
        ['non-standard'],
      );
    });
    it('should not find a standard cap in prefix', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {},
          firstMatch: [{platformName: 'Any'}],
        } as unknown as TestW3CCaps),
        [],
      );
    });
    it('should find firstMatch caps in second item of firstMatch array', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {},
          firstMatch: [{}, {'non-standard': 'dummy'}],
        } as unknown as TestW3CCaps),
        ['non-standard'],
      );
    });
    it('should remove duplicates from alwaysMatch and firstMatch', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          alwaysMatch: {'non-standard': 'something'},
          firstMatch: [{'non-standard': 'dummy'}],
        } as unknown as TestW3CCaps),
        ['non-standard'],
      );
    });
    it('should remove duplicates from firstMatch', function () {
      assert.deepStrictEqual(
        findNonPrefixedCaps({
          firstMatch: [{'non-standard': 'dummy'}, {'non-standard': 'dummy 2'}],
        } as unknown as TestW3CCaps),
        ['non-standard'],
      );
    });
    it('should remove duplicates and keep standard capabilities', function () {
      const alwaysMatch = {
        platformName: 'Fake',
        nonStandardOne: 'non-standard',
        nonStandardTwo: 'non-standard',
      };
      const firstMatch = [
        {
          nonStandardThree: 'non-standard',
          nonStandardFour: 'non-standard',
          browserName: 'FakeBrowser',
        },
        {
          nonStandardThree: 'non-standard',
          nonStandardFour: 'non-standard',
          nonStandardFive: 'non-standard',
          browserVersion: 'whateva',
        },
      ];
      assert.deepStrictEqual(findNonPrefixedCaps({alwaysMatch, firstMatch} as unknown as TestW3CCaps), [
        'nonStandardOne',
        'nonStandardTwo',
        'nonStandardThree',
        'nonStandardFour',
        'nonStandardFive',
      ]);
    });
  });

  describe('#promoteAppiumOptions', function () {
    const nonPrefixedAppiumCaps = {
      platformVersion: '14.4',
      deviceName: 'iPhone 11',
      app: '/foo/bar.app.zip',
      automationName: 'XCUITest',
    };
    const appiumCaps = Object.fromEntries(
      Object.entries(nonPrefixedAppiumCaps).map(([key, value]) => [`${APPIUM_VENDOR_PREFIX}${key}`, value]),
    );
    const standardCaps = {
      platformName: 'iOS',
    };
    it('should do nothing to caps that dont include the options', function () {
      assert.deepStrictEqual(
        promoteAppiumOptions({
          alwaysMatch: {...standardCaps, ...appiumCaps},
        } as unknown as TestW3CCaps),
        {
          alwaysMatch: {
            ...standardCaps,
            ...appiumCaps,
          },
        },
      );
    });
    it('should promote options', function () {
      assert.deepStrictEqual(
        promoteAppiumOptions({
          alwaysMatch: {
            ...standardCaps,
            [PREFIXED_APPIUM_OPTS_CAP]: {...nonPrefixedAppiumCaps},
          },
        } as unknown as TestW3CCaps),
        {
          alwaysMatch: {
            ...standardCaps,
            ...appiumCaps,
          },
        },
      );
    });
    it('should promote options inside firstMatch', function () {
      assert.deepStrictEqual(
        promoteAppiumOptions({
          alwaysMatch: {},
          firstMatch: [
            {
              ...standardCaps,
              [PREFIXED_APPIUM_OPTS_CAP]: {...nonPrefixedAppiumCaps},
            },
          ],
        } as unknown as TestW3CCaps),
        {
          alwaysMatch: {},
          firstMatch: [
            {
              ...standardCaps,
              ...appiumCaps,
            },
          ],
        },
      );
    });
    it('should overwrite caps found on the top level', function () {
      assert.deepStrictEqual(
        promoteAppiumOptions({
          alwaysMatch: {
            ...standardCaps,
            'appium:foo': 'bar',
            [PREFIXED_APPIUM_OPTS_CAP]: {...nonPrefixedAppiumCaps, foo: 'baz'},
          },
        } as unknown as TestW3CCaps),
        {
          alwaysMatch: {
            ...standardCaps,
            ...appiumCaps,
            'appium:foo': 'baz',
          },
        },
      );
    });
  });

  describe('#isW3cCaps', function () {
    it('should drop invalid W3C capabilities', function () {
      for (const invalidCaps of [
        null,
        undefined,
        [],
        {},
        {firstMatch: null},
        {firtMatch: [{}]},
        {alwaysMatch: null},
        {firstMatch: [{}], alwaysMatch: null},
        {firstMatch: [], alwaysMatch: {}},
        {firstMatch: []},
        {firstMatch: {}},
        {alwaysMatch: []},
      ] as any[]) {
        assert.strictEqual(isW3cCaps(invalidCaps), false);
      }
    });

    it('should accept valid W3C capabilities', function () {
      for (const validCaps of [
        {firstMatch: [{}]},
        {firstMatch: [{}], alaysMatch: {}},
        {firtMatch: [{}], alwaysMatch: {}},
        {alwaysMatch: {}},
      ] as any[]) {
        assert.strictEqual(isW3cCaps(validCaps), true);
      }
    });
  });

  describe('#diagnoseCaps', function () {
    it('re-exports diagnoseCaps and getMergedConstraints without exposing findUnknownCaps', function () {
      assert.strictEqual(baseDriverExports.diagnoseCaps, diagnoseCaps);
      assert.strictEqual(baseDriverExports.getMergedConstraints, getMergedConstraints);
      assert.strictEqual('findUnknownCaps' in baseDriverExports, false);
    });

    it('returns structured error without throwing when caps is not a plain object', function () {
      for (const arg of [undefined, null, 1, true, 'string', []]) {
        assert.deepStrictEqual(diagnoseCaps(arg as any, {foo: {isString: true}}), {
          valid: false,
          caps: null,
          errors: [{capability: null, message: 'must be a JSON object'}],
          warnings: [],
          unknownCaps: [],
        });
      }
    });

    it('returns valid=true with no errors or warnings for valid known caps, omits top-level nulls, and ignores standard W3C caps in unknownCaps', function () {
      const constraints = {
        platformName: {presence: true, isString: true},
        deviceName: {isString: true},
      } as const;

      const result = diagnoseCaps(
        {
          platformName: 'iOS',
          deviceName: 'iPhone',
          browserName: 'Safari',
          pageLoadStrategy: 'normal',
          timeouts: {implicit: 1000},
          ignoredNull: null,
          ignoredUndefined: undefined,
        },
        constraints,
      );
      assert.deepStrictEqual(result, {
        valid: true,
        caps: {
          platformName: 'iOS',
          deviceName: 'iPhone',
          browserName: 'Safari',
          pageLoadStrategy: 'normal',
          timeouts: {implicit: 1000},
          ignoredUndefined: undefined,
        },
        errors: [],
        warnings: [],
        unknownCaps: [],
      });
    });

    it('collects multiple constraint errors, invalid timeouts, deprecated/coercion warnings, and non-standard unknown caps without logging', function () {
      const warnSpy = mock.method(log, 'warn');
      try {
        const constraints = {
          platformName: {presence: true, isString: true},
          port: {isNumber: true},
          legacyOpt: {isString: true, deprecated: true},
          mode: {inclusion: ['a', 'b'] as const},
          noReset: {isBoolean: true},
        } as const;

        const result = diagnoseCaps(
          {
            timeouts: {script: -5},
            browserName: 'Safari',
            port: '4723',
            legacyOpt: 'old',
            mode: 'z',
            noReest: true,
            mysteryCap: 42,
          },
          constraints,
        );

        assert.strictEqual(result.valid, false);
        assert.strictEqual(warnSpy.mock.callCount(), 0);
        assert.deepStrictEqual(
          result.errors.map((e) => e.capability),
          ['timeouts', 'platformName', 'mode'],
        );
        assert.match(result.errors[0].message, /Invalid script timeout/);
        assert.match(result.errors[1].message, /'platformName' is required/);
        assert.match(result.errors[2].message, /'mode' must be contained/);

        assert.deepStrictEqual(result.unknownCaps, [{name: 'noReest', suggestion: 'noReset'}, {name: 'mysteryCap'}]);
        assert.deepStrictEqual(
          result.warnings.map((w) => ({capability: w.capability, code: w.code})),
          [
            {capability: 'port', code: 'coercion'},
            {capability: 'legacyOpt', code: 'deprecated'},
          ],
        );
      } finally {
        warnSpy.mock.restore();
      }
    });

    it('honors skipPresenceConstraint', function () {
      const constraints = {
        platformName: {presence: true, isString: true},
      } as const;

      const result = diagnoseCaps({}, constraints, {skipPresenceConstraint: true});
      assert.strictEqual(result.valid, true);
      assert.deepStrictEqual(result.errors, []);
    });

    it('logs deprecated and coercion warnings exactly once in validator.validate and validateCaps', function () {
      const constraints = {
        port: {isNumber: true},
        legacyOpt: {isString: true, deprecated: true},
      } as const;
      const caps = {port: '4723', legacyOpt: 'old'} as any;

      const warnSpy = mock.method(log, 'warn');
      try {
        assert.strictEqual(validator.validate(caps, constraints), null);
        assert.strictEqual(warnSpy.mock.callCount(), 2);
        assert.match(String(warnSpy.mock.calls[0].arguments[0]), /Number capability passed in as string/);
        assert.match(String(warnSpy.mock.calls[1].arguments[0]), /'legacyOpt' capability has been deprecated/);

        warnSpy.mock.resetCalls();
        assert.deepStrictEqual(validateCaps(caps, constraints), caps);
        assert.strictEqual(warnSpy.mock.callCount(), 2);
        assert.match(String(warnSpy.mock.calls[0].arguments[0]), /Number capability passed in as string/);
        assert.match(String(warnSpy.mock.calls[1].arguments[0]), /'legacyOpt' capability has been deprecated/);
      } finally {
        warnSpy.mock.restore();
      }
    });

    it('merges base and driver constraints via getMergedConstraints without adding methods to BaseDriver', function () {
      class CustomDriver extends BaseDriver<{customCap: {isString: true}}> {
        override desiredCapConstraints = {
          customCap: {isString: true},
        } as const;
      }

      const driver = new CustomDriver({} as InitialOpts, false);
      assert.strictEqual('diagnoseCaps' in driver, false);

      const merged = getMergedConstraints(driver);
      assert.strictEqual(Object.isFrozen(merged), true);

      const warnSpy = mock.method(driver.log, 'warn');
      try {
        const result = diagnoseCaps(
          {
            platformName: 'iOS',
            customCap: 123,
            custmCap: 'typo',
          },
          merged,
        );

        assert.strictEqual(driver.shouldValidateCaps, false);
        assert.strictEqual(warnSpy.mock.callCount(), 0);
        assert.strictEqual(result.valid, false);
        assert.deepStrictEqual(result.errors, [
          {capability: 'customCap', message: "'customCap' must be of type string"},
        ]);
        assert.deepStrictEqual(result.unknownCaps, [{name: 'custmCap', suggestion: 'customCap'}]);
      } finally {
        warnSpy.mock.restore();
      }
    });
  });
});
