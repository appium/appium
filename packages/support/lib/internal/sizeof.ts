const ECMA_SIZES = Object.freeze({
  STRING: 2,
  BOOLEAN: 4,
  NUMBER: 8,
});

/** Estimates the size in bytes of a value, counting each object once (adapted from https://github.com/miktam/sizeof). */
export function sizeOf(value: unknown): number {
  return measure(value, new WeakSet());
}

function measure(value: unknown, seen: WeakSet<object>): number {
  switch (typeof value) {
    case 'string':
      return value.length * ECMA_SIZES.STRING;
    case 'boolean':
      return ECMA_SIZES.BOOLEAN;
    case 'number':
      return ECMA_SIZES.NUMBER;
    case 'symbol':
      return (value.description?.length ?? 0) * ECMA_SIZES.STRING;
    case 'object':
      return measureObject(value, seen);
    default:
      return 0;
  }
}

function measureObject(value: object | null, seen: WeakSet<object>): number {
  if (value === null || seen.has(value)) {
    return 0;
  }
  seen.add(value);

  if (Buffer.isBuffer(value)) {
    return value.length;
  }
  if (Array.isArray(value)) {
    let bytes = 0;
    for (let i = 0, length = value.length; i < length; i++) {
      if (i in value) {
        bytes += measure(value[i], seen);
      }
    }
    return bytes;
  }

  let bytes = 0;
  for (const key of getPropertyKeys(value)) {
    const property = (value as Record<string | symbol, unknown>)[key];
    bytes += measure(key, seen);
    try {
      bytes += measure(property, seen);
    } catch (ex) {
      if (ex instanceof RangeError) {
        bytes = 0;
      }
    }
  }
  return bytes;
}

function getPropertyKeys(obj: object): (string | symbol)[] {
  const keys: (string | symbol)[] = [];
  for (const key in obj) {
    keys.push(key);
  }
  keys.push(...Object.getOwnPropertySymbols(obj));
  return keys;
}
