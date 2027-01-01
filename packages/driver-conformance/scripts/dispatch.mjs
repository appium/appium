import assert from 'node:assert/strict';

/** Keep unresolved HTTP questions separate from conditional algorithm examples. */
export function checkLocalCases(tests) {
  for (const test of tests.values()) {
    if (
      test.scope === 'duration' &&
      test.steps.some((s) =>
        s.request.body.actions.some((q) => q.actions.some((a) => ['scroll', 'pointerMove'].includes(a.type))),
      )
    ) {
      assert(test.completionCase, test.id + ' missing completion');
    }
    if (test.completionCase) {
      const target = tests.get(test.completionCase);
      assert(test.scope === 'duration' && target?.scope === 'dispatch', test.id + ' invalid completion');
      assert.deepEqual(target.initial, test.initial, test.id + ' completion initial');
      assert.deepEqual(
        target.steps.map((s) => s.request),
        test.steps.map((s) => s.request),
        test.id + ' completion input',
      );
      for (const step of target.steps) {
        assert(
          step.entry.algorithm === 'dfn-dispatch-actions-inner' &&
            step.completion &&
            step.result.kind === 'success' &&
            step.events.kind === 'not-analyzed' &&
            step.state.kind === 'not-analyzed',
          test.id + ' conditional completion',
        );
      }
    }
    if (!test.localCase) {
      continue;
    }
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
      if (items.some((a) => a.type === 'pause')) {
        assert(test.requirements.includes('R-V-025'), test.id);
      }
      if (items.some((a) => ['pointerMove', 'scroll'].includes(a.type))) {
        assert(test.requirements.includes('R-V-026'), test.id);
      }
    }
  }
}

/** Check processed fixtures independently of the disputed success wrappers. */
export function checkEntry(test, step, initial, evidence) {
  const {entry, result} = step;
  const id = test.id;
  const sequences = step.request.body?.actions;
  const element = entry?.algorithm === 'dfn-dispatch-a-scrollintoview-action';
  if (!element) {
    assert(!result?.scrollRequest && !entry?.element, id + ' unexpected scroll request');
  }
  if (test.scope === 'coordinates') {
    assert(evidence.has('dfn-get-coordinates-relative-to-an-origin'), id);
    assert(sequences.length === 1 && sequences[0].actions.length === 1, id + ' coordinate input');
    const seq = sequences[0];
    const action = seq.actions[0];
    const lookup = typeof action.origin === 'object' && action.origin !== null;
    assert.equal(Number(!!step.center) + Number(!!step.originError), Number(lookup), id + ' center input');
    if (step.originError) {
      assert(evidence.has('dfn-try'), id + ' origin evidence');
    }
    if (!step.originError) {
      const target = step.center
        ? {x: step.center.x + action.x, y: step.center.y + action.y}
        : resolve(initial.sources[seq.id], action);
      assert.deepEqual(result, {kind: 'coordinates', ...target}, id + ' coordinate result');
    }
  }
  if (test.scope !== 'coordinates') {
    assert(!step.center && !step.originError, id + ' center scope');
  }
  if (test.scope !== 'dispatch') {
    assert(!entry && !step.dispatch && !step.motionDurationMs, id + ' entry outside dispatch');
    if (test.scope === 'command' && test.requirements.some((k) => ['R-V-025', 'R-V-026'].includes(k))) {
      assert(test.localCase, id + ' missing local case');
    }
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
  if (element) {
    checkScrollRequest(test, step, ticks.flat());
  }
  const positions = structuredClone(initial.sources);
  const moved = new Set();
  const resolved = [];
  const durations = [];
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
    if (!['pointerMove', 'scroll'].includes(action.type)) {
      continue;
    }
    assert(test.requirements.includes(action.type === 'scroll' ? 'R-W-004' : 'R-P-008'), id + ' coordinate evidence');
    const {x, y} = resolve(positions[source], action);
    resolved.push({tick, id: source, x, y});
    assert(entry.viewport && test.requirements.includes('R-V-026'), id + ' missing coordinate premise');
    if (x < 0 || y < 0 || x > entry.viewport.width || y > entry.viewport.height) {
      failure = 'move target out of bounds';
      stop = {failedAt: invocation(item), notAttempted: items.slice(i + 1).map(invocation)};
      break;
    }
    if (action.duration === undefined) {
      assert(test.requirements.includes('R-T-002'), id + ' inherited duration evidence');
    }
    if (step.completion) {
      durations.push(action.duration ?? step.tickMinimumMs[tick]);
    }
    checkMotion(test.id, step, ticks[tick], item, positions[source], x, y);
    if (action.type === 'pointerMove') {
      Object.assign(positions[source], {x, y});
      moved.add(source);
      const snapshot = step.transitions?.find((t) => t.tick === tick)?.state;
      if (snapshot) {
        checkPosition(snapshot, positions, source, id);
      }
    }
  }
  assert.deepEqual(step.motionDurationMs ?? [], durations, id + ' selected durations');
  assert.deepEqual(entry.resolved ?? [], resolved, id + ' resolved coordinates');
  if (failure || ['no such window', 'move target out of bounds'].includes(result.error)) {
    assert.equal(result.error, failure, id + ' dispatch error');
  }
  assert.deepEqual(step.dispatch, stop, id + ' dispatch stop');
  if (stop) {
    checkStop(test, step, stop);
  }
  if (step.completion && durations.some((n) => n > 0)) {
    assert(step.events.kind === 'not-analyzed' && step.state.kind === 'not-analyzed', id + ' conditional completion');
  }
  if (result.kind === 'success') {
    assert.equal(result.data, null, id + ' dispatch data');
    const end = step.state.kind === 'unchanged' ? initial : step.state.value;
    if (end) {
      for (const source of moved) {
        checkPosition(end, positions, source, id);
      }
    }
  }
}

function checkPosition(snapshot, positions, source, id) {
  const actual = snapshot.sources[source];
  assert.equal(actual?.x, positions[source].x, id + ' pointer x');
  assert.equal(actual?.y, positions[source].y, id + ' pointer y');
}

function resolve(source, action) {
  assert([undefined, 'viewport', 'pointer'].includes(action.origin), 'Expected a non-element origin');
  return action.origin === 'pointer' ? {x: source.x + action.x, y: source.y + action.y} : {x: action.x, y: action.y};
}

function invocation({tick, sequence, id, action}) {
  return {tick, sequence, id, type: action.type};
}

function checkStop(test, step, stop) {
  const tick = stop.failedAt?.tick ?? stop.closedAtTick;
  const label = test.id + ' assertion after dispatch stopped';
  if (stop.failedAt) {
    assert(test.requirements.includes('R-V-003'), test.id + ' missing error propagation');
    if (stop.notAttempted.some((a) => a.tick === tick)) {
      assert(test.requirements.includes('R-X-003'), test.id);
    }
  } else {
    assert(test.requirements.includes('R-T-008'), test.id);
  }
  if (stop.notAttempted.some((a) => a.tick > tick)) {
    assert(test.requirements.includes('R-S-007'), test.id);
  }
  for (const transition of step.transitions ?? []) {
    assert(transition.tick < tick, label);
  }
  for (const event of step.events.items ?? []) {
    assert(![...stop.notAttempted, stop.failedAt].some((a) => a?.tick === event.tick && a.id === event.id), label);
  }
  for (const edge of step.order ?? []) {
    assert(!stop.notAttempted.some((a) => a.tick === edge.tick && [edge.before, edge.after].includes(a.id)), label);
  }
}

function checkScrollRequest(test, step, items) {
  const label = test.id + ' scrollIntoView projection';
  assert(test.requirements.includes('R-V-022'), label);
  const facts = step.entry.element;
  const action = items[0]?.action;
  assert(facts && items.length === 1 && action.type === 'scrollIntoView', label);
  const {onlyIfNecessary = true, block = 'end', inline = 'nearest'} = action;
  const positions = ['start', 'center', 'end', 'nearest'];
  assert(typeof onlyIfNecessary === 'boolean' && positions.includes(block) && positions.includes(inline), label);
  const none = {kind: 'none'};
  if (!facts.hasBox || !facts.available) {
    assert.deepEqual(step.result, {kind: 'error', error: 'element not interactable', scrollRequest: none}, label);
    return;
  }
  assert(test.requirements.includes('R-V-027') && typeof facts.inView === 'boolean', label);
  const skip = onlyIfNecessary && facts.inView;
  if (!skip) {
    assert(test.requirements.includes('R-V-028'), label);
  }
  const scrollRequest = skip ? none : {kind: 'required', behavior: 'instant', block, inline};
  assert.deepEqual(step.result, {kind: 'success', data: null, scrollRequest}, label);
}

// Subdivision changes wheel deltas but preserves the resolved viewport coordinates.
function checkMotion(id, step, items, {tick, id: source, action}, position, x, y) {
  if (items.filter((a) => a.id === source).length !== 1) {
    return;
  }
  const timed = items.some(({action: a}) => ['pause', 'scroll', 'pointerMove'].includes(a.type) && a.duration > 0);
  const subdividable = action.duration > 0 || (action.duration === undefined && timed);
  const events = step.events.items?.filter((e) => e.tick === tick && e.id === source) ?? [];
  const wheel = action.type === 'scroll';
  if (wheel || !subdividable) {
    for (const event of events) {
      assert.equal(event.x, x, id + ' event x');
      assert.equal(event.y, y, id + ' event y');
    }
  }
  if (subdividable) {
    return;
  }
  const changed = wheel ? action.deltaX !== 0 || action.deltaY !== 0 : position.x !== x || position.y !== y;
  if (!changed) {
    assert(!events.length, id + ' stationary operation');
  }
  if (changed && (wheel || position.subtype === 'mouse')) {
    assert(events.length === 1, id + ' missing motion');
  }
  if (changed && wheel) {
    assert.equal(events[0].deltaX, action.deltaX, id + ' wheel deltaX');
    assert.equal(events[0].deltaY, action.deltaY, id + ' wheel deltaY');
  }
}
