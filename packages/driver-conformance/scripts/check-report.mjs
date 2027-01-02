import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import Ajv from 'ajv';

import {loadActions} from './consumer.mjs';

const root = new URL('../', import.meta.url);
const schema = read(new URL('reporting/schema.json', root));
const validate = new Ajv({strict: true}).compile(schema);
const lock = read(new URL('w3c/actions.lock.json', root));
const {vectors} = loadActions(fileURLToPath(new URL('w3c/actions/', root)), lock);
const cases = new Map(vectors.map((vector) => [vector.id, vector]));

if (import.meta.main) {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/check-report.mjs <report.json>');
  process.stdout.write(JSON.stringify(checkReport(read(process.argv[2])), null, 2) + '\n');
}

/** Check downstream attribution and count observations without assigning a case verdict. */
export function checkReport(report) {
  assert(validate(report), JSON.stringify(validate.errors));
  assert.equal(report.corpusRevision, lock.corpusRevision, 'wrong corpus revision');
  assert.equal(report.corpusSha256, lock.corpusSha256, 'wrong corpus digest');
  const seen = new Set();
  const counts = new Map();
  for (const {vector, step, field, classification} of report.observations) {
    const key = [vector, step, field].join('/');
    assert(!seen.has(key), 'duplicate observation ' + key);
    seen.add(key);
    const expected = cases.get(vector)?.steps[step - 1]?.[field];
    assert(expected !== undefined, 'unknown vector, step or field ' + key);
    if (['not-analyzed', 'implementation-defined'].includes(expected.kind)) {
      assert.fail('no expectation for ' + key);
    }
    const unresolved = ['unspecified', 'insufficient-context'].includes(expected.kind);
    assert.equal(classification === 'spec-ambiguous', unresolved, 'check specification status for ' + key);
    counts.set(classification, (counts.get(classification) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}

function read(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
