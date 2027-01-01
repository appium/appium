import assert from 'node:assert/strict';

/** Keep unresolved HTTP questions separate from conditional algorithm examples. */
export function checkLocalCases(tests) {
  for (const test of tests.values()) {
    if (!test.localCase) continue;
    const local = tests.get(test.localCase);
    assert(
      test.scope === 'command' && ['dispatch', 'duration'].includes(local?.scope),
      test.id + ' invalid local case',
    );
    assert.deepEqual(test.initial, local.initial, test.id + ' changed precondition');
    assert.deepEqual(
      test.steps.map((s) => s.request),
      local.steps.map((s) => s.request),
      test.id + ' changed local input',
    );
    for (const step of test.steps) {
      assert(
        [step.state, step.events, step.response].every((x) => x.kind === 'insufficient-context') &&
          !step.order &&
          !step.transitions &&
          !step.tickMinimumMs &&
          !step.dispatch,
        test.id + ' unconditional projection',
      );
      const items = step.request.body.actions.flatMap((s) => s.actions);
      if (items.some((a) => a.type === 'pause')) assert(test.requirements.includes('R-V-025'), test.id);
      if (items.some((a) => ['pointerMove', 'scroll'].includes(a.type)))
        assert(test.requirements.includes('R-V-026'), test.id);
    }
  }
}

/** Check processed fixtures independently of the disputed success wrappers. */
export function checkEntry(test, step, initial, evidence) {
  const {entry, result} = step;
  const id = test.id;
  const sequences = step.request.body?.actions;
  const element = entry?.algorithm === 'dfn-dispatch-a-scrollintoview-action';
  if (!element) assert(!result?.scrollRequest && !entry?.element, id + ' unexpected scroll request');
  if (test.scope === 'coordinates') {
    assert(evidence.has('dfn-get-coordinates-relative-to-an-origin'), id);
    const seq = sequences[0];
    const target = resolve(initial.sources[seq.id], seq.actions[0]);
    assert.deepEqual(result, {kind: 'coordinates', ...target}, id + ' coordinate result');
  }
  if (test.scope !== 'dispatch') {
    assert(!entry && !step.dispatch, id + ' entry outside dispatch');
    if (test.scope === 'command' && test.requirements.some((k) => ['R-V-025', 'R-V-026'].includes(k)))
      assert(test.localCase, id + ' missing local case');
    return;
  }
  assert(entry && evidence.has(entry.algorithm), id + ' missing dispatch entry');

  assert.equal(entry.step, element ? 2 : 1, id + ' entry step');
  assert(initial && Array.isArray(sequences), id + ' missing dispatch inputs');
  const ticks = [];
  for (const [sequence, seq] of sequences.entries()) {
    assert.equal(initial.sources[seq.id]?.type, seq.type, id + ' missing mapped source');
    seq.actions.forEach((action, tick) => {
      (ticks[tick] ??= []).push({tick, sequence, id: seq.id, action});
    });
  }
  if (entry.closedBeforeTick !== undefined) {
    assert(
      entry.closedBeforeTick < ticks.length && entry.algorithm === 'dfn-dispatch-actions-inner',
      id + ' closure tick',
    );
  }
  if (element) checkScrollRequest(test, step, ticks.flat());
  const positions = structuredClone(initial.sources);
  const moved = new Set();
  const resolved = [];
  const items = ticks.flat();
  let failure;
  let stop;
  for (const [i, item] of items.entries()) {
    const {tick, id: source, action} = item;
    if (tick === entry.closedBeforeTick) {
      failure = 'no such window';
      stop = {closedAtTick: tick, notAttempted: items.slice(i).map(invocation)};
      break;
    }
    if (!['pointerMove', 'scroll'].includes(action.type)) continue;
    const {x, y} = resolve(positions[source], action);
    resolved.push({tick, id: source, x, y});
    assert(entry.viewport && test.requirements.includes('R-V-026'), id + ' missing coordinate premise');
    if (x < 0 || y < 0 || x > entry.viewport.width || y > entry.viewport.height) {
      failure = 'move target out of bounds';
      stop = {failedAt: invocation(item), notAttempted: items.slice(i + 1).map(invocation)};
      break;
    }
    checkInstantMotion(test.id, step, ticks[tick], item, positions[source], x, y);
    if (action.type === 'pointerMove') {
      Object.assign(positions[source], {x, y});
      moved.add(source);
      const snapshot = step.transitions?.find((t) => t.tick === tick)?.state;
      if (snapshot) checkPosition(snapshot, positions, source, id);
    }
  }
  assert.deepEqual(entry.resolved ?? [], resolved, id + ' resolved coordinates');
  if (failure || ['no such window', 'move target out of bounds'].includes(result.error)) {
    assert.equal(result.error, failure, id + ' dispatch error');
  }
  assert.deepEqual(step.dispatch, stop, id + ' dispatch stop');
  if (stop) checkStop(test, step, stop);
  if (result.kind === 'success') {
    const end = step.state.kind === 'unchanged' ? initial : step.state.value;
    if (end) for (const source of moved) checkPosition(end, positions, source, id);
  }
}

function checkPosition(snapshot, positions, source, id) {
  const actual = snapshot.sources[source];
  assert.equal(actual?.x, positions[source].x, id + ' pointer x');
  assert.equal(actual?.y, positions[source].y, id + ' pointer y');
}

function resolve(source, action) {
  assert([undefined, 'viewport', 'pointer'].includes(action.origin), 'Expected a non-element origin');
  return action.origin === 'pointer'
    ? {x: source.x + action.x, y: source.y + action.y}
    : {x: action.x, y: action.y};
}

function invocation({tick, sequence, id, action}) {
  return {tick, sequence, id, type: action.type};
}

function checkStop(test, step, stop) {
  const tick = stop.failedAt?.tick ?? stop.closedAtTick;
  const label = test.id + ' assertion after dispatch stopped';
  if (stop.failedAt) {
    assert(test.requirements.includes('R-V-003'), test.id + ' missing error propagation');
    if (stop.notAttempted.some((a) => a.tick === tick))
      assert(test.requirements.includes('R-X-003'), test.id);
  } else assert(test.requirements.includes('R-T-008'), test.id);
  if (stop.notAttempted.some((a) => a.tick > tick)) assert(test.requirements.includes('R-S-007'), test.id);
  for (const transition of step.transitions ?? []) assert(transition.tick < tick, label);
  for (const event of step.events.items ?? []) {
    assert(
      ![...stop.notAttempted, stop.failedAt].some((a) => a?.tick === event.tick && a.id === event.id),
      label,
    );
  }
  for (const edge of step.order ?? []) {
    assert(
      !stop.notAttempted.some((a) => a.tick === edge.tick && [edge.before, edge.after].includes(a.id)),
      label,
    );
  }
}

function checkScrollRequest(test, step, items) {
  const label = test.id + ' scrollIntoView projection';
  const facts = step.entry.element;
  const action = items[0]?.action;
  assert(facts && items.length === 1 && action.type === 'scrollIntoView', label);
  const {onlyIfNecessary = true, block = 'end', inline = 'nearest'} = action;
  const positions = ['start', 'center', 'end', 'nearest'];
  assert(
    typeof onlyIfNecessary === 'boolean' && positions.includes(block) && positions.includes(inline),
    label,
  );
  const none = {kind: 'none'};
  if (!facts.hasBox || !facts.available) {
    assert(test.requirements.includes('R-V-022'), label);
    assert.deepEqual(
      step.result,
      {kind: 'error', error: 'element not interactable', scrollRequest: none},
      label,
    );
    return;
  }
  assert(test.requirements.includes('R-V-027') && typeof facts.inView === 'boolean', label);
  const skip = onlyIfNecessary && facts.inView;
  if (!skip) assert(test.requirements.includes('R-V-028'), label);
  const scrollRequest = skip ? none : {kind: 'required', behavior: 'instant', block, inline};
  assert.deepEqual(step.result, {kind: 'success', scrollRequest}, label);
}

// Check the single logical manipulation only when subdivision cannot apply.
function checkInstantMotion(id, step, items, {tick, id: source, action}, position, x, y) {
  if (items.filter((a) => a.id === source).length !== 1) return;
  const timed = items.some(
    ({action: a}) => ['pause', 'scroll', 'pointerMove'].includes(a.type) && a.duration > 0,
  );
  if (action.duration > 0 || (action.duration === undefined && timed)) return;
  const events = step.events.items?.filter((e) => e.tick === tick && e.id === source) ?? [];
  const wheel = action.type === 'scroll';
  const changed = wheel ? action.deltaX !== 0 || action.deltaY !== 0 : position.x !== x || position.y !== y;
  if (!changed) assert(!events.length, id + ' stationary operation');
  if (changed && (wheel || position.subtype === 'mouse'))
    assert(step.events.kind !== 'empty', id + ' missing motion');
  for (const event of events) {
    if (event.x !== undefined) assert.equal(event.x, x, id + ' event x');
    if (event.y !== undefined) assert.equal(event.y, y, id + ' event y');
    if (wheel) {
      assert.equal(event.deltaX, action.deltaX, id + ' wheel deltaX');
      assert.equal(event.deltaY, action.deltaY, id + ' wheel deltaY');
    }
  }
}
