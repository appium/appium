import assert from 'node:assert/strict';

/** Check only local invariants for asserted, completed portions of a trace. */
export function checkProjection(test, step, initial) {
  const id = test.id;
  const sequences = step.request.body?.actions;
  if (step.response.kind === 'success' && step.request.method === 'POST') {
    assert(
      Array.isArray(sequences) && sequences.every((s) => Array.isArray(s?.actions)),
      id + ' invalid success input',
    );
    for (const seq of sequences) {
      assert(
        ['none', 'key', 'pointer', 'wheel'].includes(seq.type) && typeof seq.id === 'string',
        id + ' invalid source',
      );
      assert(
        !seq.actions.some((a) => ['pause', 'scrollIntoView', 'pointerMove', 'scroll'].includes(a?.type)),
        id + ' unresolved command path',
      );
    }
  }
  if (test.scope === 'release-tail') {
    assert.deepEqual(finalState(initial, step.state), {sources: {}, cancel: []}, id + ' reset');
  }
  if (!Array.isArray(sequences)) return;
  if (test.scope === 'constructor') {
    const source = step.result.source;
    const seq = sequences[0];
    assert.equal(source.type, seq.type, id);
    if (seq.type === 'pointer') {
      const used = new Set(
        Object.values(initial.sources)
          .filter((s) => s.type === 'pointer')
          .map((s) => s.pointerId),
      );
      let next = seq.parameters.pointerType === 'mouse' ? 0 : 2;
      while (used.has(next)) next++;
      assert.deepEqual(
        source,
        {type: 'pointer', subtype: seq.parameters.pointerType, pointerId: next, x: 0, y: 0, pressed: []},
        id + ' pointer constructor',
      );
    }
  }
  if (step.tickMinimumMs || test.scope === 'duration') {
    const times = tickDurations(sequences);
    if (step.tickMinimumMs) {
      const stop = step.dispatch?.failedAt?.tick ?? step.dispatch?.closedAtTick;
      assert.deepEqual(step.tickMinimumMs, times.slice(0, stop), id + ' tick minima');
    }
    if (test.scope === 'duration') assert.deepEqual([step.result.milliseconds], times, id + ' duration');
  }
  const size = Math.max(0, ...sequences.map((s) => s?.actions?.length ?? 0));
  const transitions = new Map();
  for (const {tick, state} of step.transitions ?? []) {
    assert(tick < size && !transitions.has(tick), id + ' invalid transition tick');
    transitions.set(tick, state);
  }
  for (const e of step.events.items ?? []) {
    const type = e.type === 'wheel' ? 'scroll' : e.type;
    assert(
      sequences.some((s) => s?.id === e.id && s.actions?.[e.tick]?.type === type),
      id + ' event subtype',
    );
  }
  if (!initial || !['command', 'dispatch'].includes(test.scope)) return;
  const end = finalState(initial, step.state);
  const success = (step.result ?? step.response).kind === 'success';
  if (!success && !transitions.size) return;
  const cancel = initial.cancel.slice();
  const pressed = new Map(
    Object.entries(initial.sources)
      .filter(([, s]) => s.type === 'key')
      .map(([k, s]) => [k, new Set(s.pressed)]),
  );
  for (let tick = 0; tick < size; tick++) {
    if (!success && tick > Math.max(...transitions.keys())) break;
    for (const seq of sequences) {
      const action = seq.actions[tick];
      if (!action) continue;
      const {type, value, button} = action;
      if (type === 'keyDown') cancel.push({id: seq.id, type: 'keyUp', value});
      if (type === 'pointerDown') cancel.push({id: seq.id, type: 'pointerUp', button});
      if (!['keyDown', 'keyUp'].includes(type)) continue;
      const keys = pressed.get(seq.id);
      const event = step.events.items?.find((e) => e.id === seq.id && e.tick === tick && e.type === type);
      // Do not infer a normalized key from an unsupported private-use mapping.
      const key = normalizedKey(value);
      if (key === undefined) pressed.delete(seq.id);
      if (!keys || key === undefined) continue;
      if (event && sequences.filter((s) => s.id === seq.id).length === 1) {
        assert.equal(event.key, key, id + ' normalized key');
        if (event.isComposing !== undefined) assert.equal(event.isComposing, false, id + ' composing');
        if (type === 'keyUp') assert(keys.has(key), id + ' unpressed release');
        assert.equal(event.repeat, type === 'keyDown' && keys.has(key), id + ' repeat');
      }
      if (type === 'keyDown') keys.add(key);
      else keys.delete(key);
    }
    const snapshot = transitions.get(tick);
    if (snapshot) checkKnownState(snapshot, cancel, pressed, id + ' transition');
  }
  if (success && end) checkKnownState(end, cancel, pressed, id + ' final');
}

/** Carry only known state across requests. */
export function finalState(initial, state) {
  if (state.kind === 'unchanged') return initial;
  if (state.kind === 'snapshot') return state.value;
  return undefined;
}

function checkKnownState(snapshot, cancel, pressed, label) {
  assert.deepEqual(snapshot.cancel, cancel, label + ' inverses');
  for (const [id, keys] of pressed) {
    const source = snapshot.sources[id];
    assert.equal(source?.type, 'key', label + ' keyboard');
    assert.deepEqual(new Set(source.pressed), keys, label + ' pressed keys');
  }
}

function tickDurations(sequences) {
  const times = [];
  for (const seq of sequences) {
    for (const [i, a] of seq.actions.entries()) {
      const timed =
        a.type === 'pause' ||
        (seq.type === 'pointer' && a.type === 'pointerMove') ||
        (seq.type === 'wheel' && a.type === 'scroll');
      const duration = timed && a.duration !== undefined ? a.duration : 0;
      assert(Number.isSafeInteger(duration) && duration >= 0, 'invalid duration');
      times[i] = Math.max(times[i] ?? 0, duration);
    }
  }
  return times;
}

function normalizedKey(value) {
  if (!/^[\uE000-\uE05D]$/u.test(value)) return value;
  return {
    '\uE003': 'Backspace',
    '\uE008': 'Shift',
    '\uE050': 'Shift',
    '\uE009': 'Control',
    '\uE00A': 'Alt',
    '\uE03D': 'Meta',
    '\uE00D': ' ',
  }[value];
}
