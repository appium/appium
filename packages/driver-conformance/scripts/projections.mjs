import assert from 'node:assert/strict';

import keys from '../w3c/actions/keys.json' with {type: 'json'};
import {checkInputs} from './inputs.mjs';

/** Check only local invariants for asserted, completed portions of a trace. */
export function checkProjection(test, step, initial) {
  const id = test.id;
  const sequences = step.request.body?.actions;
  const guard = checkInputs(test, step, initial);
  assert(!step.prefix || guard === 'coordinates', id + ' unexpected prefix');
  if (step.response.kind === 'error') {
    const end = finalState(initial, step.state);
    if (end) {
      checkKnownState(end, initial, id + ' final');
    }
    return initial;
  }
  if (['release-plan', 'constructor'].includes(test.scope) && step.state.kind === 'snapshot') {
    checkKnownState(step.state.value, initial, id + ' before dispatch or registration');
  }
  if (test.scope === 'release-tail') {
    assert.deepEqual(finalState(initial, step.state), {sources: {}, cancel: []}, id + ' reset');
  }
  if (!Array.isArray(sequences)) {
    return;
  }
  if (test.scope === 'constructor') {
    const source = step.result.source;
    const seq = sequences[0];
    assert.equal(source.type, seq.type, id);
    if (seq.type === 'key') {
      assert.deepEqual(
        source,
        {type: 'key', pressed: [], alt: false, shift: false, ctrl: false, meta: false},
        id + ' key constructor',
      );
    }
    if (seq.type === 'pointer') {
      const used = new Set(
        Object.values(initial.sources)
          .filter((s) => s.type === 'pointer')
          .map((s) => s.pointerId),
      );
      let next = seq.parameters.pointerType === 'mouse' ? 0 : 2;
      while (used.has(next)) {
        next++;
      }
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
    if (test.scope === 'duration') {
      assert.deepEqual([step.result.milliseconds], times, id + ' duration');
    }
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

  if (['duration', 'coordinates'].includes(test.scope)) {
    for (const snapshot of transitions.values()) {
      checkKnownState(snapshot, initial, id + ' calculation transition');
    }
    if (step.state.kind === 'snapshot') {
      checkKnownState(step.state.value, initial, id + ' calculation');
    }
    return initial;
  }
  if (!['command', 'dispatch'].includes(test.scope)) {
    return;
  }
  if (guard === 'processing' || guard === 'registration') {
    return;
  }
  return checkKnownActions(test, step, initial, guard, transitions, size);
}

// Expectation omissions do not erase mutations derived from completed inputs.
function checkKnownActions(test, step, initial, guard, transitions, size) {
  const {id} = test;
  const sequences = step.request.body.actions;
  const state = structuredClone(initial);
  const events = step.prefix?.events ?? step.events.items ?? [];
  const calls = [];
  const outcome = step.result ?? step.response;
  let bare = false;
  let uncertain = false;
  for (let tick = 0; tick < size; tick++) {
    for (const [sequence, seq] of sequences.entries()) {
      const action = seq.actions[tick];
      if (!action) {
        continue;
      }
      const {type, button} = action;
      const source = state.sources[seq.id];
      const call = {tick, sequence, id: seq.id, type};
      if (
        step.dispatch?.closedAtTick === tick ||
        (step.dispatch?.failedAt?.tick === tick && step.dispatch.failedAt.sequence === sequence)
      ) {
        // A completed mutation is known at the boundary, not a recovery guarantee.
        if (
          uncertain ||
          !step.dispatch.failedAt ||
          calls.some((c) => ['keyDown', 'keyUp', 'pointerDown', 'pointerUp', 'pointerMove'].includes(c.type))
        ) {
          assert(!finalState(initial, step.state), id + ' unknown recovery');
          return;
        }

        const end = finalState(initial, step.state);
        if (end) {
          checkKnownState(end, state, id + ' before failure');
        }
        return state;
      }
      calls.push(call);
      const global = modifiers(Object.values(state.sources).filter((s) => s.type === 'key'));
      if (guard === 'coordinates' && type === 'scroll') {
        if (calls.length === 1) {
          assert(!step.prefix, id + ' wheel first');
        } else {
          assert(step.prefix, id + ' missing prefix');
          assert.deepEqual(step.prefix.calls, calls, id + ' prefix order');
          assert.deepEqual(step.prefix.globalFlags, global, id + ' prefix modifiers');
          checkKnownState(step.prefix.state, state, id + ' prefix');
          assert.equal(events.length, calls.length - 1, id + ' prefix events');
        }
        return;
      }
      const matching = events.filter((e) => e.tick === tick && e.id === seq.id);
      const event = matching[0];
      if (source.type === 'key' && type !== 'pause') {
        if (!checkKey(id, step, seq.id, action, source, state.cancel, matching)) {
          bare = true;
          break;
        }
      } else if (type === 'pointerDown' || type === 'pointerUp') {
        const down = type === 'pointerDown';
        const changed = source.pressed.includes(button) !== down;
        updateSet(source, button, down);
        if (down) {
          state.cancel.push({id: seq.id, type: 'pointerUp', button});
        }
        assert.equal(matching.length, Number(changed), id + ' button dispatch');
        if (changed) {
          assert.equal(event.button, button, id + ' button');
          assert.equal(event.x, source.x, id + ' button x');
          assert.equal(event.y, source.y, id + ' button y');
        }
      } else if (type === 'pointerMove') {
        const {x, y} = step.entry.resolved.find((p) => p.tick === tick && p.id === seq.id);
        Object.assign(source, {x, y});
      } else if (type === 'pointerCancel') {
        assert.equal(matching.length, 1, id + ' logical cancellation');
        assert.equal(event.pointerId, source.pointerId, id + ' cancellation pointer ID');
        assert.equal(event.pointerType, source.subtype, id + ' cancellation pointer type');
        assert.deepEqual(
          event,
          {tick, id: seq.id, type, pointerId: source.pointerId, pointerType: source.subtype},
          id + ' cancellation event',
        );
        // Later dispatch may exit before the tick-end checks. Cleanup is already unresolved.
        for (const endTick of transitions.keys()) {
          assert(endTick < tick, id + ' unresolved cancellation cleanup');
        }
        uncertain = true;
      }
      if (['pointer', 'wheel'].includes(source.type) && type !== 'pointerCancel') {
        for (const e of matching) {
          checkFlags(e, global, id);
          if (source.type === 'pointer') {
            const attributes =
              type === 'pointerUp'
                ? {}
                : Object.fromEntries(
                    pointerAttributes.filter((k) => Object.hasOwn(action, k)).map((k) => [k, action[k]]),
                  );
            assert.deepEqual(e.attributes ?? {}, attributes, id + ' attributes');
            assert.equal(e.pointerId, source.pointerId, id + ' pointer ID');
            assert.equal(e.pointerType, source.subtype, id + ' pointer type');
            assert.deepEqual(new Set(e.buttons), new Set(source.pressed), id + ' buttons');
          }
        }
      }
    }
    if (bare) {
      break;
    }
    if (transitions.has(tick)) {
      checkKnownState(transitions.get(tick), state, id + ' transition');
    }
  }
  if (!step.entry?.element) {
    assert.equal(outcome.kind, bare ? 'insufficient-context' : 'success', id + ' dispatch outcome');
  }
  const end = finalState(initial, step.state);
  if (uncertain) {
    assert(!end, id + ' unresolved cancellation cleanup');
  }
  if (end && !uncertain) {
    checkKnownState(end, state, id + ' final');
  }
  return uncertain ? undefined : state;
}

// An unpressed keyUp exits before producing an explicit success result.
function checkKey(id, step, sourceId, {type, value}, source, cancel, matching) {
  const event = matching[0];
  const row = keys[value] ?? {};
  const key = row.key ?? value;
  const down = type === 'keyDown';
  const held = source.pressed.includes(key);
  if (!down && !held) {
    assert(
      step.result?.kind === 'insufficient-context' &&
        step.entry?.algorithm === 'dfn-dispatch-a-keyup-action' &&
        step.events.kind === 'empty',
      id + ' unpressed release',
    );
    return false;
  }
  assert(matching.length === 1 && event.type === type, id + ' required key');
  assert.equal(event.key, key, id + ' normalized key');
  assert.equal(event.repeat, down && held, id + ' repeat');
  assert.equal(event.isComposing, false, id + ' composing');
  assert.equal(event.location, row.location ?? 0, id + ' location');
  if (row.codes) {
    assert(
      row.codes.length === 1 ? event.code === row.codes[0] : row.codes.includes(event.code) || event.code === undefined,
      id + ' code',
    );
  } else {
    assert.equal(event.code, undefined, id + ' undefined code');
  }
  const flag = {Shift: 'shift', Control: 'ctrl', Alt: 'alt', Meta: 'meta'}[key];
  if (flag) {
    source[flag] = down;
  }
  updateSet(source, key, down);
  const flags = modifiers([source]);
  if (!down) {
    delete flags.altKey;
  }
  checkFlags(event, flags, id);
  if (down) {
    cancel.push({id: sourceId, type: 'keyUp', value});
  }
  return true;
}

function updateSet(source, value, add) {
  const set = new Set(source.pressed);
  if (add) {
    set.add(value);
  } else {
    set.delete(value);
  }
  source.pressed = [...set];
}

const pointerAttributes = [
  'width',
  'height',
  'pressure',
  'tangentialPressure',
  'tiltX',
  'tiltY',
  'twist',
  'altitudeAngle',
  'azimuthAngle',
];
const flags = ['alt', 'ctrl', 'shift', 'meta'];

function modifiers(sources) {
  return Object.fromEntries(flags.map((f) => [f + 'Key', sources.some((s) => s[f])]));
}

function checkFlags(event, expected, id) {
  for (const f of flags) {
    assert.equal(event[f + 'Key'], expected[f + 'Key'], id + ' ' + f + 'Key');
  }
}

function finalState(initial, state) {
  if (state.kind === 'unchanged') {
    return initial;
  }
  if (state.kind === 'snapshot') {
    return state.value;
  }
}

function checkKnownState(snapshot, expected, label) {
  assert.deepEqual(snapshot.cancel, expected.cancel, label + ' inverses');
  assert.deepEqual(new Set(Object.keys(snapshot.sources)), new Set(Object.keys(expected.sources)), label + ' sources');
  for (const [id, {pressed, ...rest}] of Object.entries(expected.sources)) {
    const {pressed: actual, ...fields} = snapshot.sources[id];
    assert.deepEqual(new Set(actual), new Set(pressed), label + ' pressed keys or buttons');
    assert.deepEqual(fields, rest, label + ' source fields');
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
