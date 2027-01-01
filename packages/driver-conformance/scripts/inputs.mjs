import assert from 'node:assert/strict';

const subtypes = {
  none: ['scrollIntoView'],
  key: ['keyDown', 'keyUp'],
  pointer: ['pointerDown', 'pointerUp', 'pointerMove', 'pointerCancel'],
  wheel: ['scroll'],
};
const invalid = 'invalid argument';

/** Check the first supported input guard, independently of expected outputs. */
export function checkInputs(test, step, initial) {
  const {scope, id, context} = test;
  const sequences = step.request.body?.actions;
  assert.equal(!!context, scope === 'command', id + ' command context');
  if (scope === 'command') {
    const outcome = commandGuard(test, step.request, initial);
    const {kind, error} = step.response;
    if (kind === 'success') {
      assert.equal(outcome, 'ready', id + ' invalid success input or unresolved command path');
    } else if (kind === 'error') {
      assert.equal(error, outcome, id + ' command guard');
      assert(
        step.events.kind === 'empty' && !step.transitions && !step.order && !step.tickMinimumMs,
        id + ' pre-dispatch error',
      );
    } else {
      assert(['registration', 'processing', 'coordinates'].includes(outcome), id + ' unresolved guard');
      if (outcome === 'registration') {
        assert(
          [step.events, step.state].every((x) => x.kind === 'insufficient-context') &&
            !step.order &&
            !step.transitions &&
            !step.tickMinimumMs,
          id + ' unresolved registration',
        );
      }
      assert.equal(!!test.localCase, outcome !== 'registration', id + ' local link');
    }
    return outcome;
  }
  if (scope === 'processing') {
    assert(sequences.length === 1 && sequences[0].actions.length === 1, id);
    const seq = sequences[0];
    const item = seq.actions[0];
    assert(step.events.kind === 'empty' && step.state.kind === 'unchanged', id + ' processing scope');
    const validResult = item.type === 'pause' ? 'processedPause' : 'success';
    const expected = validItem(seq.type, item) ? validResult : invalid;
    assert.equal(step.result.error ?? step.result.kind, expected, id + ' processing guard');
    if (expected === 'success') {
      assert(seq.type === 'pointer' && item.type !== 'pointerCancel', id);
      const data = {...item, pointerType: seq.parameters.pointerType};
      if (item.type === 'pointerMove' && item.origin === undefined) {
        data.origin = 'viewport';
      }
      assert.deepEqual(step.result.data, data, id + ' processed action');
    }
  }
  if (['dispatch', 'duration'].includes(scope)) {
    for (const seq of sequences) {
      assert(
        typeof seq.type === 'string' &&
          Object.hasOwn(subtypes, seq.type) &&
          seq.actions.every((a) => validItem(seq.type, a)),
        id + ' invalid processed item',
      );
      if (seq.type === 'pointer' && seq.parameters) {
        assert.equal(seq.parameters.pointerType, initial.sources[seq.id]?.subtype, id + ' pointer subtype');
      }
    }
  }
}

function commandGuard(test, request, initial) {
  const {context} = test;
  if (request.method === 'POST' && !object(request.body)) {
    return invalid;
  }
  if (context === 'closed') {
    return 'no such window';
  }
  if (context === 'notifying-alert') {
    return 'unexpected alert open';
  }
  if (request.method === 'DELETE') {
    return 'release';
  }
  const sequences = request.body.actions;
  if (!Array.isArray(sequences)) {
    return invalid;
  }
  let outcome = 'ready';
  for (const seq of sequences) {
    if (typeof seq?.type !== 'string' || !Object.hasOwn(subtypes, seq.type) || typeof seq.id !== 'string') {
      return invalid;
    }
    if (seq.type === 'pointer' && seq.parameters !== undefined) {
      const p = seq.parameters;
      if (!object(p) || (p.pointerType !== undefined && !['mouse', 'pen', 'touch'].includes(p.pointerType))) {
        return invalid;
      }
    }
    const mapped = Object.hasOwn(initial.sources, seq.id) ? initial.sources[seq.id] : undefined;
    if (mapped && (mapped.type !== seq.type || mapped.type === 'pointer')) {
      return invalid;
    }
    if (seq.type === 'pointer' && !mapped) {
      // The constructor call omits subtype. Later guards cannot establish a command verdict.
      return 'registration';
    }
    if (!Array.isArray(seq.actions)) {
      return invalid;
    }
    if (!mapped && seq.actions.length) {
      outcome = 'registration';
    }
    for (const item of seq.actions) {
      if (!validItem(seq.type, item, test)) {
        return invalid;
      }
      if (['pause', 'scrollIntoView'].includes(item.type)) {
        return 'processing';
      }
      if (item.type === 'scroll' && outcome === 'ready') {
        outcome = 'coordinates';
      }
    }
  }
  return outcome;
}

function object(value) {
  return value !== null && typeof value === 'object';
}

function element(value) {
  return object(value) && Object.hasOwn(value, 'element-6066-11e4-a52e-4f735466cecf');
}

function unsigned(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

// Only the item fields represented by the draft. Do not segment grapheme clusters.
function validItem(source, a, test) {
  if (!object(a) || !Object.hasOwn(subtypes, source)) {
    return false;
  }
  const {type, duration, origin = 'viewport', value} = a;
  const timed = duration === undefined || unsigned(duration);
  if (type === 'pause') {
    return timed;
  }
  if (!subtypes[source].includes(type)) {
    return false;
  }
  if (source === 'key') {
    if (value === 'ab') {
      assert(
        test?.requirements.includes('R-V-011') &&
          test.conditions.endsWith('Assume "ab" consists of two code points and two separate grapheme clusters.'),
        'missing ASCII segmentation premise',
      );
      return false;
    }
    if (typeof value !== 'string' || !value.length) {
      return false;
    }
    assert(Array.from(value).length === 1, 'unresolved grapheme segmentation');
    return true;
  }
  if (source === 'none') {
    const {onlyIfNecessary = true, block = 'end', inline = 'nearest'} = a;
    return (
      element(a.element) &&
      typeof onlyIfNecessary === 'boolean' &&
      [block, inline].every((p) => ['start', 'center', 'end', 'nearest'].includes(p))
    );
  }
  const absolute = origin === 'viewport' || element(origin);
  if (source === 'wheel') {
    return timed && absolute && [a.x, a.y, a.deltaX, a.deltaY].every(Number.isSafeInteger);
  }
  if (type === 'pointerCancel') {
    return true;
  }
  if (type === 'pointerMove') {
    if (!timed || (!absolute && origin !== 'pointer') || ![a.x, a.y].every(Number.isFinite)) {
      return false;
    }
  } else if (!unsigned(a.button)) {
    return false;
  }
  const range = (n, min, max, check = Number.isFinite) => n === undefined || (check(n) && n >= min && n <= max);
  return (
    range(a.width, 0, Infinity) &&
    range(a.height, 0, Infinity) &&
    range(a.pressure, 0, 1) &&
    range(a.tangentialPressure, -1, 1) &&
    range(a.tiltX, -90, 90, Number.isInteger) &&
    range(a.tiltY, -90, 90, Number.isInteger) &&
    range(a.twist, 0, 359, Number.isInteger) &&
    range(a.altitudeAngle, 0, Math.PI / 2) &&
    range(a.azimuthAngle, 0, 2 * Math.PI)
  );
}
