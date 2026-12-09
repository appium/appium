import type {UniversalNameMap} from '../../lib/types.js';

/** Flattens a name map into `[universal name, platform, platform-specific name]` triples. */
export function entriesOf(nameMap: UniversalNameMap): [string, string, string][] {
  return Object.entries(nameMap).flatMap(([universalName, platformNames]) =>
    Object.entries(platformNames).flatMap(([platform, names]) =>
      (Array.isArray(names) ? names : [names]).map((name): [string, string, string] => [universalName, platform, name]),
    ),
  );
}

/**
 * Returns `[platform:name, resolved name, expected universal name]` for every platform-specific
 * name that the lookup does not resolve to its own universal name. The lookups return the first
 * match, so a name listed under two universal names resolves to the wrong one.
 */
export function findMisresolvedNames(
  nameMap: UniversalNameMap,
  lookup: (name: string, platform: string) => string | null,
): [string, string | null, string][] {
  return entriesOf(nameMap)
    .map(([universalName, platform, name]): [string, string | null, string] => [
      `${platform}:${name}`,
      lookup(name, platform),
      universalName,
    ])
    .filter(([, actual, expected]) => actual !== expected);
}
