export type EventRoute = 'local' | 'both' | 'upstream';

// the modules that the specs define; they are known to browsers, unlike the extensions of an implementation
const W3C_MODULES: ReadonlySet<string> = new Set([
  'browser',
  'bluetooth',
  'browsingContext',
  'emulation',
  'input',
  'log',
  'network',
  'permissions',
  'script',
  'session',
  'speculation',
  'storage',
  'userAgentClientHints',
  'webExtension',
]);

/**
 * Decide which side handles a subscription to an event or to a whole module
 *
 * @param name An event name (`log.entryAdded`) or a module name (`log`)
 * @param declared The event names that the driver and the plugins of the session declare, see {@linkcode declaredEvents}
 */
export function classifyBidiEvent(name: string, declared: Iterable<string> = []): EventRoute {
  const local = [...declared];
  const moduleName = moduleOf(name);
  // the `appium:` vendor prefix belongs to Appium, so no upstream server can know such an event
  const matches =
    name.startsWith('appium:') ||
    local.some((event) => event === name || (name === moduleOf(event) && !name.includes('.')));
  if (!matches) {
    return 'upstream';
  }
  return W3C_MODULES.has(moduleName) ? 'both' : 'local';
}

/**
 * Collect the names of the events that the extensions declare in `newBidiEvents`. The class of an
 * extension may come from an older version of the API, so everything is checked.
 *
 * @param extensions The instances of the driver and the plugins of a session
 */
export function declaredEvents(extensions: object[]): string[] {
  const names: string[] = [];
  for (const ext of extensions) {
    const map = (ext?.constructor as {newBidiEvents?: unknown} | undefined)?.newBidiEvents;
    if (!isRecord(map)) {
      continue;
    }
    for (const [moduleName, events] of Object.entries(map)) {
      if (isRecord(events)) {
        names.push(...Object.keys(events).map((event) => `${moduleName}.${event}`));
      }
    }
  }
  return names;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function moduleOf(name: string): string {
  return name.split('.')[0];
}
