/**
 * Recursively freezes `value`, skipping already `seen` objects.
 * Functions are only frozen when `isRoot` is set.
 */
export function freezeDeep(value: unknown, seen: WeakSet<object>, isRoot = false): void {
  const isObject = !!value && typeof value === 'object';
  // A top-level function was frozen by the previous implementation, so keep
  // accepting it at the root; nested functions stay untouched as before.
  if ((!isObject && !(isRoot && typeof value === 'function')) || seen.has(value as object)) {
    return;
  }
  // Remember visited objects so circular and shared references terminate
  // instead of recursing until the call stack overflows.
  seen.add(value as object);
  let propNames: string[];
  try {
    propNames = Object.getOwnPropertyNames(value as object);
  } catch {
    return;
  }
  for (const name of propNames) {
    freezeDeep((value as Record<string, unknown>)[name], seen);
  }
  Object.freeze(value);
}
