export type EventRoute = 'local' | 'both' | 'upstream';

const W3C_MODULES: ReadonlySet<string> = new Set([
  'browser',
  'browsingContext',
  'emulation',
  'input',
  'log',
  'network',
  'script',
  'session',
  'storage',
  'webExtension',
]);

/**
 * Decide which side handles a subscription to an event or to a whole module
 *
 * @param name An event name (`log.entryAdded`) or a module name (`log`)
 * @param declared The event names that the driver and the plugins of the session declare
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

/** Read the declared event names defensively: an extension may come with an older base driver */
export function declaredEvents(extensions: object[]): string[] {
  return extensions.flatMap((ext) => {
    const names = (ext as {bidiEventNames?: unknown})?.bidiEventNames;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
  });
}

function moduleOf(name: string): string {
  return name.split('.')[0];
}
