import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'actions-corpus-'));
after(() => rmSync(temp, {recursive: true, force: true}));
for (const folder of ['w3c', 'scripts']) cpSync(join(root, folder), join(temp, folder), {recursive: true});
const require = createRequire(import.meta.url);
symlinkSync(dirname(dirname(require.resolve('ajv/package.json'))), join(temp, 'node_modules'), 'junction');

function run() {
  const result = spawnSync(process.execPath, ['scripts/validate.mjs'], {cwd: temp, encoding: 'utf8'});
  assert.ifError(result.error);
  return result;
}

function change(name, file, id, edit, error) {
  test(name, () => {
    const path = join(temp, 'w3c/actions', file + '.json');
    const orig = readFileSync(path, 'utf8');
    const suite = JSON.parse(orig);
    const vector = suite.find((v) => v.id === id);
    edit(vector, vector.steps[0]);
    try {
      writeFileSync(path, JSON.stringify(suite));
      const result = run();
      if (!error) assert.equal(result.status, 0, result.stderr);
      else {
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, error);
      }
    } finally {
      writeFileSync(path, orig);
    }
  });
}

change('accept a space in events, held keys and inverses', 'expected/keyboard', 'T-K-001', (_, s) => {
  s.request.body.actions[0].actions[0].value = ' ';
  Object.assign(s.events.items[0], {key: ' ', code: 'Space'});
  s.state.value.sources.k.pressed = [' '];
  s.state.value.cancel[0].value = ' ';
});
change(
  'null body fails before Perform Actions',
  'expected/validation',
  'T-V-001',
  (_, s) => (s.request.body = null),
);
change(
  'tick maximum is not a sum',
  'expected/timing',
  'T-T-012',
  (_, s) => (s.tickMinimumMs = [18, 2]),
  /tick minima/,
);
change(
  'check maximum safe duration without dispatch',
  'expected/timing',
  'T-T-007',
  (_, s) => (s.result.milliseconds = 0),
  /duration/,
);
change(
  'reject nonexistent transition',
  'expected/keyboard',
  'T-K-003',
  (_, s) => (s.transitions[0].tick = 99),
  /invalid transition tick/,
);
change(
  'reject wrong action subtype',
  'expected/keyboard',
  'T-K-003',
  (_, s) => (s.events.items[0].type = 'keyUp'),
  /event subtype/,
);
change(
  'carry repeat across requests',
  'expected/keyboard',
  'T-K-008',
  (v) => (v.steps[1].events.items[0].repeat = false),
  /repeat/,
);
change(
  'duplicate down still appends',
  'expected/pointer',
  'T-P-024',
  (_, s) => s.state.value.cancel.pop(),
  /final inverses/,
);
change(
  'reject reused pointer ID',
  'expected/input-state',
  'T-S-015',
  (_, s) => (s.result.source.pointerId = 2),
  /pointer constructor/,
);
change(
  'require reset projection',
  'expected/input-state',
  'T-S-012',
  (_, s) => (s.state = {kind: 'unchanged'}),
  /reset/,
);
change(
  'reject success without actions',
  'expected/validation',
  'T-V-002',
  (_, s) => (s.response = {kind: 'success', status: 200, value: null}),
  /invalid success input/,
);
change('check numbered references', 'requirements', 'R-V-004', (r) => (r.steps = '999'), /invalid citation/);
change(
  'check nested step ranges',
  'requirements',
  'R-S-012',
  (r) => (r.steps = '1.9–1.11'),
  /invalid citation/,
);
change(
  'reject wrong HTTP status',
  'expected/validation',
  'T-V-001',
  (_, s) => (s.response.status = 500),
  /T-V-001/,
);
change(
  'reverse the undo plan',
  'expected/input-state',
  'T-S-010',
  (_, s) => s.result.actions.reverse(),
  /T-S-010/,
);
change(
  'no implicit HTTP verdict for pause',
  'expected/timing',
  'T-T-001',
  (_, s) => (s.events = {kind: 'empty'}),
  /unconditional projection/,
);
change(
  'no state guarantee across unresolved coordinates',
  'expected/wheel',
  'T-W-011',
  (_, s) => (s.state = {kind: 'unchanged'}),
  /unconditional projection/,
);
change(
  'reject mismatched local input',
  'expected/wheel',
  'T-W-011',
  (_, s) => s.request.body.actions[0].actions[0].x++,
  /changed local input/,
);
change(
  'check the second pointer-relative pair',
  'expected/pointer',
  'T-P-028',
  (_, s) => (s.entry.resolved[1].x = -5),
  /resolved coordinates/,
);
change(
  'check raw coordinate arithmetic',
  'expected/pointer',
  'T-P-038',
  (_, s) => (s.result.y = 3),
  /coordinate result/,
);
change(
  'dispatch cannot silently omit its premise',
  'expected/pointer',
  'T-P-027',
  (_, s) => delete s.entry.resolved,
  /resolved coordinates/,
);
change(
  'viewport bounds are inclusive',
  'expected/wheel',
  'T-W-021',
  (_, s) => (s.entry.viewport.width = 99),
  /dispatch error/,
);
change(
  'forbid the later pointerUp',
  'expected/pointer',
  'T-P-036',
  (_, s) => (s.dispatch.notAttempted = []),
  /dispatch stop/,
);
change(
  'no transition at the failed tick',
  'expected/pointer',
  'T-P-036',
  (_, s) => (s.transitions[0].tick = 1),
  /assertion after dispatch stopped/,
);
change(
  'no key dispatch after wheel failure',
  'expected/mixed-input',
  'T-X-009',
  (_, s) => s.events.items.push({...s.events.items[0], id: 'b', key: 'b'}),
  /assertion after dispatch stopped/,
);
change(
  'no ordering edge to an unattempted item',
  'expected/mixed-input',
  'T-X-009',
  (_, s) => s.order.push({tick: 0, before: 'w', after: 'b'}),
  /assertion after dispatch stopped/,
);
change(
  'closure precedes all actions in the tick',
  'expected/timing',
  'T-T-014',
  (_, s) => delete s.dispatch,
  /dispatch stop/,
);
change(
  'the early return excludes a scroll request',
  'expected/validation',
  'T-V-035',
  (_, s) =>
    (s.result.scrollRequest = {kind: 'required', behavior: 'instant', block: 'end', inline: 'nearest'}),
  /scrollIntoView projection/,
);
change(
  'a box is required before the in-view test',
  'expected/validation',
  'T-V-034',
  (_, s) => (s.result = {kind: 'success', scrollRequest: {kind: 'none'}}),
  /scrollIntoView projection/,
);
change(
  'force a request even in view',
  'expected/validation',
  'T-V-036',
  (_, s) => (s.result.scrollRequest = {kind: 'none'}),
  /scrollIntoView projection/,
);
change(
  'default block is end',
  'expected/validation',
  'T-V-037',
  (_, s) => (s.result.scrollRequest.block = 'start'),
  /scrollIntoView projection/,
);
change(
  'preserve explicit inline position',
  'expected/validation',
  'T-V-038',
  (_, s) => (s.result.scrollRequest.inline = 'center'),
  /scrollIntoView projection/,
);
change(
  'unavailable element fails even with a box',
  'expected/validation',
  'T-V-039',
  (_, s) => delete s.result.scrollRequest,
  /scrollIntoView projection/,
);
change(
  'default onlyIfNecessary is true',
  'expected/validation',
  'T-V-040',
  (_, s) => (s.request.body.actions[0].actions[0].onlyIfNecessary = false),
  /scrollIntoView projection/,
);
change(
  'omitted pause duration differs from zero',
  'expected/validation',
  'T-V-041',
  (_, s) => (s.result.duration = 0),
  /processed duration/,
);
change(
  'keep the shorter keyboard held',
  'expected/mixed-input',
  'T-X-016',
  (_, s) => (s.state.value.sources.b.pressed = []),
  /final pressed keys/,
);
change(
  'validate the pressed set after a repeat',
  'expected/keyboard',
  'T-K-003',
  (_, s) => (s.transitions[1].state.sources.k.pressed = []),
  /transition pressed keys/,
);
change(
  'do not compare time on a failed tick',
  'expected/timing',
  'T-T-014',
  (_, s) => (s.tickMinimumMs = [0, 0]),
  /tick minima/,
);
change(
  'reject a wrong completed tick minimum before failure',
  'expected/timing',
  'T-T-014',
  (_, s) => (s.tickMinimumMs = [1]),
  /tick minima/,
);
change(
  'a skipped hover still updates position',
  'expected/pointer',
  'T-P-033',
  (_, s) => (s.state = {kind: 'unchanged'}),
  /pointer x/,
);
change(
  'pointer position agrees with each transition',
  'expected/pointer',
  'T-P-028',
  (_, s) => (s.transitions[0].state.sources.p.y = 2),
  /pointer y/,
);
change(
  'check zero-duration wheel deltas',
  'expected/wheel',
  'T-W-019',
  (_, s) => (s.events.items[0].deltaY = 3),
  /wheel deltaY/,
);
change(
  'literal undefined is not a missing duration',
  'expected/validation',
  'T-V-041',
  (_, s) => (s.request.body.actions[0].actions[0].duration = 'undefined'),
  /invalid pause duration/,
);
change(
  'a successful command cannot silently introduce pause forwarding',
  'expected/keyboard',
  'T-K-001',
  (_, s) => s.request.body.actions[0].actions.push({type: 'pause'}),
  /unresolved command path/,
);
change(
  'changed mouse position cannot require silence',
  'expected/pointer',
  'T-P-027',
  (_, s) => (s.events = {kind: 'empty'}),
  /missing motion/,
);
