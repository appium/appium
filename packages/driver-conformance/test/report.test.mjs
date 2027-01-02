import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {checkReport} from '../scripts/check-report.mjs';

const root = new URL('../', import.meta.url);
const example = JSON.parse(readFileSync(new URL('reporting/example.json', root), 'utf8'));
const [response, events, unresolved] = example.observations;

test('the CLI counts observations separately without a whole-vector verdict', () => {
  const output = execFileSync(process.execPath, ['scripts/check-report.mjs', 'reporting/example.json'], {cwd: root});
  assert.deepEqual(JSON.parse(output), {conformant: 1, unobservable: 1, 'spec-ambiguous': 1});
});

test('preserve each implementation classification on a defined field', () => {
  for (const classification of [
    'conformant',
    'intentional-deviation',
    'platform-adaptation',
    'unsupported',
    'non-conformant',
    'unobservable',
  ]) {
    assert.deepEqual(checkReport({...example, observations: [{...response, classification}]}), {
      [classification]: 1,
    });
  }
});

test('resolve local outcomes, repeated steps and explicitly unspecified state', () => {
  const observations = [
    {...events, vector: 'T-X-009', field: 'dispatch'},
    {...unresolved, vector: 'T-X-009', field: 'state'},
    {...unresolved, vector: 'T-W-018', step: 2},
  ];
  assert.deepEqual(checkReport({...example, observations}), {unobservable: 1, 'spec-ambiguous': 2});
});

test('reject stale identity, ungrounded claims, duplicate rows and expectation overrides', () => {
  for (const change of [
    {corpusRevision: 'other'},
    {corpusSha256: '0'.repeat(64)},
    {observations: []},
    {observations: [response, {...response, classification: 'non-conformant'}]},
    {observations: [{...unresolved, classification: 'conformant'}]},
    {observations: [{...response, vector: 'T-X-009'}]},
    {observations: [{...response, vector: 'T-X-009', field: 'state'}]},
  ]) {
    assert.throws(() => checkReport({...example, ...change}));
  }
  for (const change of [
    {step: 0},
    {step: 2},
    {vector: 'T-Z-999'},
    {field: 'order'},
    {field: 'request'},
    {classification: 'pass'},
    {classification: 'spec-ambiguous'},
    {reason: ' '},
    {evidence: ''},
    {expected: {}},
  ]) {
    assert.throws(() => checkReport({...example, observations: [{...response, ...change}]}));
  }
});
