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
for (const folder of ['w3c', 'scripts']) {
  cpSync(join(root, folder), join(temp, folder), {recursive: true});
}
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
    edit(vector, vector.steps[0], suite);
    try {
      writeFileSync(path, JSON.stringify(suite));
      const result = run();
      if (!error) {
        assert.equal(result.status, 0, result.stderr);
      } else {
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
change('null body fails before Perform Actions', 'expected/validation', 'T-V-001', (_, s) => (s.request.body = null));
change('tick maximum is not a sum', 'expected/timing', 'T-T-012', (_, s) => (s.tickMinimumMs = [18, 2]), /tick minima/);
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
change('check nested step ranges', 'requirements', 'R-S-012', (r) => (r.steps = '1.9–1.11'), /invalid citation/);
change('reject wrong HTTP status', 'expected/validation', 'T-V-001', (_, s) => (s.response.status = 500), /T-V-001/);
change('reverse the undo plan', 'expected/input-state', 'T-S-010', (_, s) => s.result.actions.reverse(), /T-S-010/);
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
  (_, s) => (s.result.scrollRequest = {kind: 'required', behavior: 'instant', block: 'end', inline: 'nearest'}),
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

const mixed = 'expected/mixed-input';
const keyboard = 'expected/keyboard';
const pointer = 'expected/pointer';
const timing = 'expected/timing';
const validation = 'expected/validation';
const input = 'expected/input-state';
const wheel = 'expected/wheel';
const omitted = {kind: 'not-analyzed', reason: 'No observation.'};

change('require the key before scroll', mixed, 'T-X-001', (_, s) => delete s.prefix, /required key|missing prefix/);
change('retain prefix order', mixed, 'T-X-005', (_, s) => s.prefix.calls.reverse(), /prefix order/);
change(
  'retain the raw inverse at the boundary',
  mixed,
  'T-X-008',
  (_, s) => s.prefix.state.cancel.pop(),
  /prefix inverses/,
);
change(
  'another source still holds Shift',
  mixed,
  'T-X-005',
  (_, s) => (s.prefix.globalFlags.shiftKey = false),
  /prefix modifiers/,
);
change(
  'no prefix after an unresolved pause',
  mixed,
  'T-X-003',
  (v, s, all) => (s.prefix = all[0].steps[0].prefix),
  /unexpected prefix|prefix evidence/,
);
change(
  'do not turn a local failure into HTTP failure',
  mixed,
  'T-X-008',
  (_, s) =>
    (s.response = {
      kind: 'error',
      error: 'move target out of bounds',
      status: 500,
      stringFields: ['message', 'stacktrace'],
    }),
  /missing protocol evidence|command guard/,
);
change('retain local input links', mixed, 'T-X-001', (v) => delete v.localCase, /missing local case/);
change(
  'request two needs an explicit premise',
  wheel,
  'T-W-018',
  (v) => delete v.steps[1].assumeInitialAfterCompletion,
  /conditional continuation/,
);
change('check the completed wheel minimum', timing, 'T-T-015', (_, s) => (s.tickMinimumMs = [4]), /tick minima/);
change('check the completed move minimum', timing, 'T-T-016', (_, s) => (s.tickMinimumMs = [3]), /tick minima/);
change(
  'retain DOM processing opportunity',
  timing,
  'T-T-015',
  (_, s) => delete s.completion.domProcessingOpportunity,
  /completion/,
);
change('retain pending wait condition', timing, 'T-T-016', (_, s) => (s.completion.pendingWaits = 1), /completion/);
change(
  'no silence assertion during timed movement',
  timing,
  'T-T-016',
  (_, s) => (s.events = {kind: 'empty'}),
  /conditional completion/,
);
change('link calculation and completion', timing, 'T-T-006', (v) => delete v.completionCase, /missing completion/);
change('accept another consistent minimum', timing, 'T-T-006', (v, s, all) => {
  const target = all.find((t) => t.id === v.completionCase).steps[0];
  for (const step of [s, target]) {
    step.request.body.actions[0].actions[0].duration = 12;
  }
  s.result.milliseconds = 12;
  target.tickMinimumMs = [12];
  target.motionDurationMs = [12];
});
change('check repeat before failure', mixed, 'T-X-009', (_, s) => (s.events.items[0].repeat = true), /repeat/);
change('check key before final failure', mixed, 'T-X-015', (_, s) => (s.events = {kind: 'empty'}), /required key/);
change('carry unobserved but known state', keyboard, 'T-K-008', (v, s) => (s.state = omitted));
change(
  'omitting observation cannot erase repeat',
  keyboard,
  'T-K-008',
  (v, s) => {
    s.state = omitted;
    v.steps[1].events.items[0].repeat = false;
  },
  /repeat/,
);
change(
  'check unknown subtype',
  input,
  'T-S-003',
  (_, s) => s.request.body.actions[0].actions.push({type: 'bad'}),
  /invalid success/,
);
change(
  'reject silent first down',
  input,
  'T-S-003',
  (_, s) => s.request.body.actions[0].actions.push({type: 'keyDown', value: 'a'}),
  /required key/,
);
change(
  'check source type',
  keyboard,
  'T-K-001',
  (_, s) => (s.request.body.actions[0].type = 'wheel'),
  /invalid success/,
);
change('require mapped source', keyboard, 'T-K-001', (v) => delete v.initial.sources.k, /invalid success/);
change(
  'no HTTP success for an unpressed up',
  keyboard,
  'T-K-002',
  (v) => (v.initial.sources.k.pressed = []),
  /unpressed release/,
);
change(
  'no local success for bare return',
  keyboard,
  'T-K-004',
  (_, s) => (s.result = {kind: 'success', data: null}),
  /unpressed release/,
);
change('key constructor flags', input, 'T-S-013', (_, s) => (s.result.source.shift = true), /key constructor/);
change(
  'negative button cannot succeed',
  pointer,
  'T-P-003',
  (_, s) => (s.result = {kind: 'success'}),
  /processing guard/,
);
change('check processed attributes', pointer, 'T-P-021', (_, s) => (s.result.data.pressure = 0), /processed action/);
change(
  'check error against open context',
  validation,
  'T-V-002',
  (_, s) => Object.assign(s.response, {status: 404, error: 'no such window'}),
  /command guard/,
);
change(
  'valid pair cannot yield invalid argument',
  validation,
  'T-V-020',
  (_, s) => (s.request.body.actions[0].actions[1].value = 'b'),
  /command guard/,
);
change(
  'button on an incompatible processed source',
  pointer,
  'T-P-023',
  (_, s) => (s.request.body.actions[0].actions[0] = {type: 'keyDown', value: 'a'}),
  /invalid processed item/,
);
for (const duration of [-1, 0.5, 0]) {
  change(
    'check linked scroll duration ' + duration,
    wheel,
    'T-W-011',
    (v, s, all) => {
      for (const step of [s, all.find((t) => t.id === v.localCase).steps[0]]) {
        step.request.body.actions[0].actions[0].duration = duration;
      }
    },
    duration === 0 ? undefined : /unresolved guard|invalid processed item/,
  );
}
change(
  'check local duration independently',
  wheel,
  'T-W-019',
  (_, s) => (s.request.body.actions[0].actions[0].duration = -1),
  /invalid processed item/,
);
change('require key manipulation', keyboard, 'T-K-001', (_, s) => (s.events = {kind: 'empty'}), /required key/);
change(
  'one required logical key per press',
  keyboard,
  'T-K-001',
  (_, s) => s.events.items.push(s.events.items[0]),
  /required key|unique/,
);
change('check raw key code', keyboard, 'T-K-001', (_, s) => (s.events.items[0].code = 'KeyB'), /code/);
change('do not omit a listed code', keyboard, 'T-K-001', (_, s) => delete s.events.items[0].code, /code/);
change('source Shift', 'expected/modifiers', 'T-M-001', (_, s) => (s.events.items[0].shiftKey = false), /shiftKey/);
change('global Shift', mixed, 'T-X-010', (_, s) => (s.events.items[1].shiftKey = false), /shiftKey/);
change(
  'wheel first has no Shift yet',
  mixed,
  'T-X-011',
  (_, s) => (s.events.items.find((e) => e.type === 'wheel').shiftKey = true),
  /shiftKey/,
);
change('unordered logical items', mixed, 'T-X-010', (_, s) => s.events.items.reverse());
change('check pointer button', pointer, 'T-P-023', (_, s) => (s.events.items[0].button = 1), /button/);
change('check button set', pointer, 'T-P-023', (_, s) => (s.events.items[0].buttons = []), /buttons/);
change(
  'check pressed buttons after down',
  pointer,
  'T-P-023',
  (_, s) => (s.transitions[0].state.sources.p.pressed = []),
  /pressed/,
);
change(
  'stable pointer identity',
  pointer,
  'T-P-027',
  (_, s) => (s.state.value.sources.p.pointerId = 1),
  /source fields/,
);
change('reserved mouse ID', pointer, 'T-P-033', (v) => (v.initial.sources.p.pointerId = 0), /reserved pointer/);
change('independent element center', pointer, 'T-P-040', (_, s) => s.center.x++, /coordinate result/);
change('unrelated numbered step', 'requirements', 'R-S-012', (r) => (r.steps = '1.1'), /inverse citation/);
change('reject padded numbers', 'requirements', 'R-V-004', (r) => (r.steps = '01'), /invalid citation/);
change('reject invented table', 'requirements', 'R-K-001', (r) => (r.steps = 'table 999'), /invalid citation/);
change('check secondary steps', 'requirements', 'R-V-026', (r) => (r.also[0].steps = '99'), /invalid citation/);
for (const raw of ['\uE00D', '\t', 'A']) {
  change('raw-key control ' + JSON.stringify(raw), keyboard, 'T-K-001', (_, s) => {
    const key = raw === '\uE00D' ? ' ' : raw;
    s.request.body.actions[0].actions[0].value = raw;
    const event = s.events.items[0];
    event.key = key;
    if (key === ' ') {
      event.code = 'Space';
    }
    if (key === '\t') {
      delete event.code;
    }
    s.state.value.sources.k.pressed = [key];
    s.state.value.cancel[0].value = raw;
  });
}
change(
  'explicit zero overrides tick duration',
  timing,
  'T-T-017',
  (_, s) => (s.motionDurationMs[0] = 7),
  /selected durations/,
);
change(
  'missing duration inherits tick duration',
  timing,
  'T-T-018',
  (_, s) => (s.motionDurationMs[1] = 0),
  /selected durations/,
);
change(
  'propagate origin lookup failure',
  pointer,
  'T-P-041',
  (_, s) => (s.result.error = 'no such element'),
  /origin error/,
);
change(
  'compare down pressure',
  pointer,
  'T-P-023',
  (_, s) => (s.events.items[0].attributes.pressure = 0),
  /attributes/,
);
change('compare move tilt', pointer, 'T-P-027', (_, s) => (s.events.items[0].attributes.tiltY = 2), /attributes/);
change(
  'no invented recovery after a partial tick',
  mixed,
  'T-X-009',
  (_, s) => (s.state = {kind: 'unchanged'}),
  /unknown recovery/,
);

change(
  'require logical cancellation',
  pointer,
  'T-P-035',
  (_, s) => (s.events = {kind: 'empty'}),
  /logical cancellation/,
);
change(
  'reject another pointer',
  pointer,
  'T-P-035',
  (_, s) => (s.events.items[0].pointerId = 99),
  /cancellation pointer ID/,
);
change(
  'respect stipulated type',
  pointer,
  'T-P-035',
  (_, s) => (s.events.items[0].pointerType = 'pen'),
  /cancellation pointer type/,
);
change('allow a transition before cancellation', pointer, 'T-P-035', (v, s) => {
  s.request.body.actions[0].actions.unshift({type: 'pause'});
  s.events.items[0].tick = 1;
  s.transitions = [{tick: 0, state: v.initial}];
});
for (const tick of [0, 1]) {
  change(
    'reject a transition at tick ' + tick + ' after cancellation in tick 0',
    pointer,
    'T-P-035',
    (v, s) => {
      s.request.body.actions[0].actions.push({type: 'pause'});
      s.transitions = [{tick, state: v.initial}];
    },
    /unresolved cancellation cleanup/,
  );
}
change(
  'reject a cleared button set on the cancellation event',
  pointer,
  'T-P-035',
  (_, s) => (s.events.items[0].buttons = []),
  /cancellation event/,
);
change('cancel the supplied pointer without cleanup claims', pointer, 'T-P-035', (v, s) => {
  v.initial.sources.p.pointerId = 99;
  s.events.items[0].pointerId = 99;
});

for (const [file, id] of [
  [timing, 'T-T-006'],
  [pointer, 'T-P-040'],
]) {
  change(
    'reject lost calculation sources ' + id,
    file,
    id,
    (_, s) => {
      s.state = {kind: 'snapshot', value: {sources: {}, cancel: []}};
    },
    /calculation sources/,
  );
  change('accept equivalent calculation state ' + id, file, id, (v, s) => {
    s.state = {kind: 'snapshot', value: v.initial};
  });
  change('allow unobserved calculation state ' + id, file, id, (_, s) => (s.state = omitted));
}

change(
  'check explicit timed wheel origin',
  mixed,
  'T-X-005',
  (v, s, all) => {
    const local = all.find((t) => t.id === v.localCase).steps[0];
    for (const step of [s, local]) {
      step.request.body.actions[1].actions[0].duration = 5;
    }
    local.events.items[1].x = -999;
  },
  /event x/,
);
for (const shifted of [false, true]) {
  change(
    'inherited duration with ' + (shifted ? 'shifted' : 'fixed') + ' wheel origin',
    mixed,
    'T-X-003',
    (v, s, all) => {
      const local = all.find((t) => t.id === v.localCase).steps[0];
      for (const step of [s, local]) {
        step.request.body.actions[1].actions.push({type: 'pause', duration: 5});
      }
      const wheelEvent = local.events.items[1];
      wheelEvent.deltaX = 1;
      local.events.items.push({...wheelEvent, deltaY: 0, y: wheelEvent.y + Number(shifted)});
    },
    shifted ? /event y/ : undefined,
  );
}
for (const [file, id] of [
  [pointer, 'T-P-027'],
  [mixed, 'T-X-013'],
]) {
  change(
    'require inherited duration evidence ' + id,
    file,
    id,
    (v) => {
      v.requirements = v.requirements.filter((r) => r !== 'R-T-002');
      v.anchors = v.anchors.filter((a) => a !== 'dfn-computing-the-tick-duration');
    },
    /inherited duration evidence/,
  );
}
