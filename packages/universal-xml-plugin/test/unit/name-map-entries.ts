import type {UniversalNameMap} from '../../lib/types.js';

/** Flattens a name map into `[universal name, platform, platform-specific name]` triples. */
export function entriesOf(nameMap: UniversalNameMap): [string, string, string][] {
  return Object.entries(nameMap).flatMap(([universalName, platformNames]) =>
    Object.entries(platformNames).flatMap(([platform, names]) =>
      (Array.isArray(names) ? names : [names]).map((name): [string, string, string] => [universalName, platform, name]),
    ),
  );
}
