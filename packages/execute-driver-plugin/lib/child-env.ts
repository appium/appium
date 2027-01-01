import type {ForkOptions} from 'node:child_process';

/**
 * Returns the fork options of a child that skips TLS checks for the given host.
 * Webdriver reads only NO_PROXY, when the child starts, and matches it as written.
 * Node's env proxy mode makes webdriver use the global dispatcher, which ignores strictSSL,
 * so that mode is turned off for the child.
 */
export function childForkOptions(bypassHost: string): ForkOptions {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_PROXY: [process.env.NO_PROXY, bypassHost].filter(Boolean).join(','),
  };
  for (const key of envKeys(env, 'NODE_USE_ENV_PROXY')) {
    delete env[key];
  }
  for (const key of envKeys(env, 'NODE_OPTIONS')) {
    const value = env[key];
    if (!value) {
      continue;
    }
    const kept = nodeOptionTokens(value)
      .filter((token) => !isEnvProxyFlag(token.parsed))
      .map((token) => token.raw);
    if (kept.length) {
      env[key] = kept.join(' ');
    } else {
      delete env[key];
    }
  }
  return {env, execArgv: withoutEnvProxyFlag(process.execArgv)};
}

// process.env folds case on Windows, but the object copied above does not
function envKeys(env: NodeJS.ProcessEnv, name: string): string[] {
  if (process.platform !== 'win32') {
    return Object.hasOwn(env, name) ? [name] : [];
  }
  const wanted = name.toLowerCase();
  return Object.keys(env).filter((key) => key.toLowerCase() === wanted);
}

// Node accepts dashes or underscores. Quotes are not part of the flag name.
const ENV_PROXY_FLAG = /^--use[-_]env[-_]proxy$/;

interface NodeOptionToken {
  raw: string;
  parsed: string;
}

// ParseNodeOptionsEnvVar: a backslash escapes the next character only inside quotes,
// a quote toggles that state and is not copied, and a space splits only outside quotes.
function nodeOptionTokens(value: string): NodeOptionToken[] {
  const tokens: NodeOptionToken[] = [];
  let isInString = false;
  let raw = '';
  let parsed = '';
  let started = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === '\\' && isInString) {
      if (index + 1 === value.length) {
        break;
      }
      raw += character + value[index + 1];
      parsed += value[++index];
      started = true;
      continue;
    }
    if (character === ' ' && !isInString) {
      if (started) {
        tokens.push({raw, parsed});
        raw = '';
        parsed = '';
        started = false;
      }
      continue;
    }
    if (character === '"') {
      isInString = !isInString;
      raw += character;
      continue;
    }
    raw += character;
    parsed += character;
    started = true;
  }
  if (started) {
    tokens.push({raw, parsed});
  }
  return tokens;
}

function isEnvProxyFlag(name: string): boolean {
  return ENV_PROXY_FLAG.test(name.replaceAll('\\', '').replaceAll('"', ''));
}

function withoutEnvProxyFlag(args: readonly string[]): string[] {
  return args.filter((arg) => !isEnvProxyFlag(arg));
}
