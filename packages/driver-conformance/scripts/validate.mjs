import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import Ajv from 'ajv';

import {checkCitation, countSteps, keyRows} from './citations.mjs';
import {checkIntegrity, checkReview} from './consumer.mjs';
import {checkEntry, checkLocalCases} from './dispatch.mjs';
import {checkCandidate, checkHistory} from './review.mjs';

const root = new URL('../w3c/actions/', import.meta.url);
const args = process.argv.slice(2);
const write = args.includes('--write-coverage');
const candidate = args.includes('--candidate');
const history = args.includes('--history');
const sources = args.filter((arg) => arg.startsWith('--source='));
assert(sources.length <= 1, 'duplicate --source');
const [source] = sources;
assert(
  args.every((arg) => ['--candidate', '--history', '--write-coverage'].includes(arg) || /^--source=.+/.test(arg)),
  'Unknown argument',
);
assert(!(candidate && history), 'choose either candidate validation or historical verification');
const lock = candidate ? null : JSON.parse(readFileSync(new URL('../actions.lock.json', root), 'utf8'));
if (!candidate) {
  checkIntegrity(fileURLToPath(root), lock);
}
// The projection module imports the key table from the corpus.
const {checkProjection} = await import('./projections.mjs');
const schema = read('schema');
const ajv = new Ajv({strict: true, allErrors: true});
ajv.addSchema(schema, 'actions');
const pin = checked('specification', 'pin');
const review = checked('review/review-status', 'review');
if (lock) {
  assert.equal(review.status, 'accepted', 'accepted corpus required');
  assert.equal(review.corpusRevision, lock.corpusRevision);
  assert.equal(pin.sha256, lock.specificationSha256);
}
const catalog = checked('requirements', 'catalog');
const categories = schema.definitions.requirement.properties.category.enum;
const requirements = new Map();
const tests = new Map();
const coverage = new Map();
const categoryCodes = {
  'input-state': 'S',
  validation: 'V',
  keyboard: 'K',
  modifiers: 'M',
  pointer: 'P',
  wheel: 'W',
  timing: 'T',
  'mixed-input': 'X',
};
const scopedResults = {
  'release-plan': 'undo',
  'release-tail': 'reset',
  constructor: 'created',
  duration: 'duration',
  coordinates: 'coordinates',
};
const suiteSizes = new Map();
const unasserted = [];
const statuses = new Map([
  ['invalid argument', 400],
  ['no such window', 404],
  ['unexpected alert open', 500],
  ['move target out of bounds', 500],
]);

if (source) {
  const bytes = readFileSync(source.slice('--source='.length));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256, 'Unexpected source digest');
  const ids = new Set(Array.from(bytes.toString().matchAll(/\sid="([^"]+)"/g), (m) => m[1]));
  for (const anchor of pin.anchors) {
    assert(ids.has(anchor), 'Missing HTML id ' + anchor);
  }
  const html = bytes.toString();
  assert.deepEqual(read('keys'), keyRows(html), 'Stale keyboard tables');
  for (const [anchor, counts] of Object.entries(pin.stepCounts)) {
    assert.deepEqual(countSteps(html, anchor), counts, 'Stale step inventory: ' + anchor);
  }
  process.stdout.write('Verified SHA-256, keyboard tables and ' + pin.anchors.length + ' anchors.\n');
}
for (const req of catalog) {
  checkRecord(req, requirements, req.category);
  for (const citation of [req, ...(req.also ?? [])]) {
    assert(pin.anchors.includes(citation.algorithm), req.id + ' missing algorithm');
    checkCitation({id: req.id, ...citation}, pin.stepCounts, pin.definitions);
  }
  if (req.id === 'R-S-012') {
    assert(req.algorithm === 'dfn-dispatch-tick-actions' && req.steps === '1.9–1.10', req.id + ' inverse citation');
  }
  for (const anchor of [req.section, req.algorithm]) {
    assert(pin.anchors.includes(anchor), req.id + ' unknown anchor ' + anchor);
  }
  coverage.set(req.id, []);
}
const files = readdirSync(new URL('expected/', root)).filter((name) => name.endsWith('.json'));
assert.deepEqual(files.sort(), categories.map((c) => c + '.json').sort(), 'Unexpected category files');
for (const category of categories) {
  const suite = checked('expected/' + category, 'suite');
  suiteSizes.set(category, suite.length);
  for (const test of suite) {
    checkRecord(test, tests, category);
    const related = test.requirements.map((id) => {
      assert(requirements.has(id), test.id + ' unknown requirement ' + id);
      coverage.get(id).push(test.id);
      return requirements.get(id);
    });
    assert(
      related.some((r) => r.category === category),
      test.id + ' lacks category evidence',
    );
    const anchors = new Set(related.flatMap((r) => [r.section, r.algorithm]));
    assert.deepEqual(new Set(test.anchors), anchors, test.id + ' anchors differ from requirements');
    const normative = related.filter((r) => r.classification === 'normative');
    checkState(test.initial, test.id);
    const evidence = new Set(normative.map((r) => r.algorithm));
    let asserted = false;
    let state = test.initial;
    for (const step of test.steps) {
      assert.equal(
        !!step.assumeInitialAfterCompletion,
        state === undefined && !!test.localCase,
        test.id + ' conditional continuation',
      );
      if (step.assumeInitialAfterCompletion) {
        state = test.initial;
      }
      if (checkEvidence(test, step, evidence)) {
        asserted = true;
      }
      checkScope(test, step, evidence);
      checkExpectations(test, step, evidence);
      checkEntry(test, step, state, evidence);
      state = checkProjection(test, step, state);
    }
    if (!asserted) {
      unasserted.push(test.id);
    }
  }
}
checkLocalCases(tests);
checkReview(review, pin, [...requirements.keys(), ...tests.keys()]);
if (candidate) {
  checkCandidate(review);
}
const report = renderCoverage();
const path = new URL('review/coverage.md', root);
if (write && candidate && review.status === 'draft') {
  writeFileSync(path, report);
} else {
  assert(
    readFileSync(path, 'utf8') === report,
    'Stale coverage. Only regenerate with --candidate --write-coverage on a draft.',
  );
}
process.stdout.write(
  catalog.length +
    ' requirements, ' +
    tests.size +
    ' vectors, ' +
    [...coverage.values()].filter((v) => v.length).length +
    ' requirements referenced. Review status: ' +
    review.status +
    '.\n',
);

if (candidate) {
  process.stdout.write('Authoring candidate only. Accepted content integrity not checked.\n');
} else {
  process.stdout.write('Content integrity verified. Corpus SHA-256 ' + lock.corpusSha256 + '\n');
  if (!history) {
    process.stdout.write('Git provenance not checked. Use --history to verify the original commits.\n');
  } else {
    const unavailable = checkHistory(review, lock.acceptanceCommit);
    if (unavailable) {
      process.stderr.write('Git provenance unavailable. ' + unavailable + '\n');
      process.exitCode = 2;
    } else {
      process.stdout.write('Git provenance verified at ' + lock.acceptanceCommit + '\n');
    }
  }
}

function read(name) {
  return JSON.parse(readFileSync(new URL(name + '.json', root), 'utf8'));
}

function checked(name, definition) {
  const value = read(name);
  const validate = ajv.getSchema('actions#/definitions/' + definition);
  assert(validate(value), name + ': ' + ajv.errorsText(validate.errors));
  return value;
}

function checkRecord(record, map, category) {
  assert.equal(record.id.split('-')[1], categoryCodes[category], record.id + ' category mismatch');
  assert(!map.has(record.id), 'Duplicate ' + record.id);
  assert.equal(record.status, review.status, record.id);
  map.set(record.id, record);
}

function checkEvidence(test, step, evidence) {
  const outcomes = [step.events, step.response, step.state, step.result].filter(Boolean);
  if (
    outcomes.some((x) =>
      [
        'success',
        'error',
        'required',
        'empty',
        'unchanged',
        'snapshot',
        'undo',
        'reset',
        'created',
        'duration',
        'coordinates',
        'processedPause',
      ].includes(x.kind),
    ) ||
    step.prefix ||
    step.order ||
    step.tickMinimumMs ||
    step.transitions
  ) {
    assert(evidence.size, test.id + ' assertion without normative evidence');
    return true;
  }

  return false;
}

function checkScope(test, step, evidence) {
  if (test.scope === 'command') {
    assert(!step.result, test.id + ' algorithm result in command case');
    const endpoint = step.request.method === 'POST' ? 'perform-actions' : 'release-actions';
    assert(
      evidence.has('dfn-' + endpoint) ||
        (step.request.method === 'POST' &&
          (step.request.body === null || typeof step.request.body !== 'object') &&
          evidence.has('processing-model')),
      test.id + ' missing command evidence',
    );
    if (['error', 'success'].includes(step.response.kind)) {
      assert(evidence.has('dfn-send-a-response'), test.id + ' missing protocol evidence');
    }
    if (step.response.kind === 'error') {
      assert(
        evidence.has('dfn-error-response-data') && test.requirements.includes('R-V-016'),
        test.id + ' missing error mapping',
      );
    }
  } else {
    const release = test.scope.startsWith('release-');
    assert.equal(step.request.method, release ? 'DELETE' : 'POST', test.id);
    assert(step.result && step.response.kind === 'not-analyzed', test.id + ' expected scoped result only');
    if (test.scope === 'coordinates' && step.originError) {
      assert.equal(step.result.error, step.originError, test.id + ' origin error');
    } else if (Object.hasOwn(scopedResults, test.scope)) {
      assert.equal(step.result.kind, scopedResults[test.scope], test.id);
    } else {
      assert(!Object.values(scopedResults).includes(step.result.kind), test.id);
    }
    if (test.scope === 'release-plan') {
      assert.deepEqual(step.result.actions, test.initial.cancel.toReversed(), test.id);
    }
  }
}

function checkExpectations(test, step, evidence) {
  if (step.result?.kind === 'processedPause') {
    assert(test.scope === 'processing' && evidence.has('dfn-process-a-pause-action'), test.id + ' pause evidence');
    const item = step.request.body.actions[0].actions[0];
    assert.equal(item.type, 'pause', test.id);
    assert(
      item.duration === undefined || (Number.isSafeInteger(item.duration) && item.duration >= 0),
      test.id + ' invalid pause duration',
    );
    assert.equal(
      step.result.duration,
      Object.hasOwn(item, 'duration') ? item.duration : 'undefined',
      test.id + ' processed duration',
    );
  }
  if (test.scope === 'dispatch' && test.requirements.includes('R-T-003')) {
    assert(step.tickMinimumMs, test.id + ' missing completed ticks');
  }
  assert.equal(!!step.completion, !!step.tickMinimumMs, test.id + ' completion conditions');
  if (step.prefix) {
    checkState(step.prefix.state, test.id);
    for (const req of [
      'R-X-005',
      'R-M-004',
      'R-S-006',
      'R-S-007',
      'R-V-005',
      'R-V-006',
      'R-V-007',
      'R-V-010',
      'R-S-003',
      'R-T-004',
      'R-W-001',
      'R-W-002',
      'R-W-003',
      'R-T-006',
    ]) {
      assert(test.requirements.includes(req), test.id + ' prefix evidence ' + req);
    }
  }
  if (step.tickMinimumMs) {
    assert(
      test.requirements.includes('R-T-003') &&
        evidence.has('dfn-computing-the-tick-duration') &&
        evidence.has('dfn-dispatch-actions-inner'),
      test.id + ' missing timing evidence',
    );
  }
  if (step.response.kind === 'error') {
    assert.equal(step.response.status, statuses.get(step.response.error), test.id);
  }
  if (step.state.kind === 'snapshot') {
    checkState(step.state.value, test.id);
  }
  for (const transition of step.transitions ?? []) {
    checkState(transition.state, test.id);
  }
  const sequences = step.request.body?.actions;
  if (step.order) {
    assert(
      (test.scope === 'dispatch' || evidence.has('dfn-extract-an-action-sequence')) &&
        evidence.has('dfn-dispatch-tick-actions'),
      test.id + ' missing ordering evidence',
    );
  }
  if (step.events.items || step.order || step.tickMinimumMs || step.transitions) {
    assert(Array.isArray(sequences), test.id + ' expected action sequences');
  }
  if (Array.isArray(sequences)) {
    if (sequences.length && step.response.kind === 'success') {
      assert(
        evidence.has('dfn-process-an-input-source-action-sequence'),
        test.id + ' missing source processing evidence',
      );
    }
    for (const event of step.prefix?.events ?? step.events.items ?? []) {
      if (event.type === 'keyDown' || event.type === 'keyUp') {
        for (const req of [
          'R-K-001',
          'R-K-002',
          'R-K-003',
          ...(event.type === 'keyDown'
            ? ['R-K-004', 'R-M-001', 'R-S-012']
            : ['R-K-005', 'R-K-006', 'R-M-002', 'R-M-003']),
        ]) {
          assert(test.requirements.includes(req), test.id + ' key evidence ' + req);
        }
      } else if (event.type !== 'pointerCancel') {
        assert(test.requirements.includes('R-M-004'), test.id + ' global evidence');
      }
      const algorithm =
        {wheel: 'perform-a-scroll', pointerMove: 'perform-a-pointer-move'}[event.type] ??
        'dispatch-a-' + event.type.toLowerCase() + '-action';
      assert(evidence.has('dfn-' + algorithm), test.id + ' missing dispatch evidence for ' + event.type);
      assert(
        sequences.some((seq) => seq?.id === event.id && seq.actions?.[event.tick]),
        test.id + ' event outside input',
      );
    }

    for (const edge of step.order ?? []) {
      const ids = sequences.filter((seq) => seq.actions[edge.tick]).map((seq) => seq.id);
      assert(
        ids.includes(edge.before) && ids.indexOf(edge.before) < ids.indexOf(edge.after),
        test.id + ' invalid dispatch order',
      );
    }
  }
}

function checkState(state, id) {
  for (const item of state.cancel) {
    assert.equal(state.sources[item.id]?.type, item.type === 'keyUp' ? 'key' : 'pointer', id + ' invalid inverse');
  }
  const pointers = Object.values(state.sources).filter((s) => s.type === 'pointer');
  for (const p of pointers) {
    assert(p.subtype === 'mouse' || p.pointerId >= 2, id + ' reserved pointer ID');
  }
  assert.equal(new Set(pointers.map((p) => p.pointerId)).size, pointers.length, id + ' duplicate pointer ID');
}

function renderCoverage() {
  const lines = [
    '# Actions draft coverage',
    '',
    review.corpusRevision + ' · [WebDriver ' + pin.date + '](' + pin.url + ')',
    '',
    'Generated by `scripts/validate.mjs --write-coverage`. A link records use of a requirement, including a limitation. It does not establish full branch coverage or independent review.',
    '',
    '| Category | Normative | Implementation-defined | Unspecified | Insufficient context | Vectors |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const category of [...categories, 'Total']) {
    const group = catalog.filter((r) => category === 'Total' || r.category === category);
    const counts = schema.definitions.requirement.properties.classification.enum.map(
      (c) => group.filter((r) => r.classification === c).length,
    );
    const count = category === 'Total' ? tests.size : suiteSizes.get(category);
    lines.push('| ' + [category, ...counts, count].join(' | ') + ' |');
  }
  lines.push(
    '',
    '## Scope and verdicts',
    '',
    '| Scope | Cases with assertions | Questions only |',
    '| --- | ---: | ---: |',
    ...schema.definitions.vector.properties.scope.enum.map((scope) => {
      const group = [...tests.values()].filter((t) => t.scope === scope);
      const open = group.filter((t) => unasserted.includes(t.id)).length;
      return '| ' + [scope, group.length - open, open].join(' | ') + ' |';
    }),
    '',
    '## Command questions and conditional coverage',
    '',
    'Final HTTP outcomes remain open. The prefix column records independently comparable facts before the first unresolved return. Linked cases supply their own premises.',
    '',
    '| Command | Prefix | Local case | Scope | Unresolved requirements |',
    '| --- | --- | --- | --- | --- |',
    ...[...tests.values()]
      .filter((t) => t.localCase)
      .map(
        (t) =>
          '| ' +
          [
            t.id,
            t.steps.some((s) => s.prefix) ? 'Key input, inverse list and modifiers through scroll step 4' : '—',
            t.localCase,
            tests.get(t.localCase).scope,
            t.requirements.filter((k) => requirements.get(k).classification === 'insufficient-context').join(', '),
          ].join(' | ') +
          ' |',
      ),
    '',
    '## Conditional timing',
    '',
    'The linked cases share the same processed tick. The completion check assumes successful dispatch and completion. Neither establishes termination.',
    '',
    ...[...tests.values()]
      .filter((t) => t.completionCase)
      .map(
        (t) =>
          '- ' +
          t.id +
          ' → ' +
          t.completionCase +
          ' · computed minimum, no pending waits and DOM processing opportunity.',
      ),
    '',
    '## Evidence by projection',
    '',
    'The traceability links below include premises and limitations. For the revised comparisons use these roles.',
    '',
    '| Projection | Conclusion | Premise | Limitation |',
    '| --- | --- | --- | --- |',
    '| Command prefix | R-T-004, R-S-006, R-X-005 and R-M-004 establish ordered calls and global flags. R-S-012 adds an inverse only on down. | R-V-004–007, R-V-010, R-S-003, R-W-001–003 and idle queue | R-V-026 leaves final response and state open. R-V-025 can intervene earlier. |',
    '| Logical key | R-K-001–004, R-K-006 and R-M-001–002 supply the compared fields. | Mapped source and its own pressed set | R-K-005 exits early. R-M-003 excludes release altKey. |',
    '| Timed motion | R-W-004 or R-P-008 selects duration. R-T-002 computes the maximum and R-T-003 governs completion. | Processed tick, R-P-007 pair supplied at step 5 and successful dispatch | R-V-026, R-P-016, R-W-006 and R-T-007 leave forwarding, scheduling and upper bounds open. |',
    '| Pointer manipulation | R-P-011–012, R-P-017 and R-M-004 govern buttons, attributes where specified and global flags. | Existing mapped identity and matching processed type | R-P-010 permits a hover no-op. R-S-010 describes allocation only. |',
    '| Coordinates | R-P-007 and R-V-003 cover arithmetic or propagation. | Supplied pointer, viewport offsets or element callback result | R-V-026 concerns the caller only. |',
    '',
    '## Traceability',
    '',
    '| Requirement | Domain | Classification | Source | Vectors |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const r of catalog) {
    lines.push(
      '| ' +
        [
          r.id,
          r.applicability,
          r.classification,
          [r, ...(r.also ?? [])]
            .map((c) => '[' + c.algorithm + ' ' + c.steps + '](' + pin.url + '#' + c.algorithm + ')')
            .join(', '),
          coverage.get(r.id).join(', ') || '**None**',
        ].join(' | ') +
        ' |',
    );
  }
  const missing = catalog.filter((r) => !coverage.get(r.id).length);
  const unsupported = [...tests.values()].filter(
    (t) => !t.requirements.some((id) => requirements.get(id).classification === 'normative'),
  );
  lines.push(
    '',
    '## Review queue',
    '',
    '- Without a vector — ' + (missing.map((r) => r.id).join(', ') || 'none'),
    '- Without a normative link — ' + (unsupported.map((t) => t.id).join(', ') || 'none'),
    '- Without an assertable outcome — ' + (unasserted.join(', ') || 'none'),
    '- Algorithm-only cases, browser assumptions, unresolved dependencies and gaps are discussed in [ambiguities](ambiguities.md). Normative links need human review for sufficiency.',
    '',
  );
  return lines.join('\n');
}
