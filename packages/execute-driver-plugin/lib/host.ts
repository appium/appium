import type {ForkOptions} from 'node:child_process';
import {type AddressInfo, isIP} from 'node:net';

import {net} from '@appium/support';

// Node accepts dashes or underscores in option names, and NODE_OPTIONS may put a flag in double quotes.
const ENV_PROXY_FLAG = /^"?--use[-_]env[-_]proxy"?$/;

/**
 * Returns the hostname of the server as it appears in a request URL, or `null` if it is not a valid host.
 */
export function requestHostname(serverHost: string): string | null {
  try {
    return new URL(`https://${net.formatHostnameForUrl(serverHost)}/`).hostname;
  } catch {
    return null;
  }
}

function bareHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

// Node writes ::ffff:127.0.0.2 as ::ffff:7f00:2. The first group holds the first two octets of the IPv4 address.
function isMappedLoopback(host: string): boolean {
  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host);
  return Boolean(mapped && Number.parseInt(mapped[1], 16) >> 8 === 127);
}

/**
 * Whether the server listens on a loopback or a wildcard address.
 * Loopback includes 127.0.0.0/8 in any spelling the URL parser accepts, such as `127.1`.
 * 0.0.0.0 and :: are the wildcard listen addresses.
 */
export function isLocalServerHost(serverHost: string): boolean {
  const normalized = requestHostname(serverHost);
  if (!normalized) {
    return false;
  }
  const host = bareHostname(normalized);
  if (host === 'localhost' || host === '::1' || host === '::' || host === '0.0.0.0') {
    return true;
  }
  if (isIP(host) === 4) {
    return host.startsWith('127.');
  }
  return isMappedLoopback(host);
}

/**
 * Returns the address the child should connect to. `localhost` can resolve to another loopback address
 * than the one the server is bound to, and nothing would catch that while TLS checks are skipped.
 */
export function connectHost(serverHost: string, server?: {address(): AddressInfo | string | null}): string {
  if (requestHostname(serverHost) !== 'localhost') {
    return serverHost;
  }
  const address = server?.address();
  return address && typeof address === 'object' ? address.address : serverHost;
}

function nodeOptionTokens(value: string): string[] {
  return value.match(/(?:[^\s"]+|"(?:\\.|[^"\\])*")+/g) ?? [];
}

function withoutEnvProxyFlag(args: string[]): string[] {
  return args.filter((arg) => !ENV_PROXY_FLAG.test(arg));
}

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
  delete env.NODE_USE_ENV_PROXY;
  if (env.NODE_OPTIONS) {
    const kept = withoutEnvProxyFlag(nodeOptionTokens(env.NODE_OPTIONS));
    if (kept.length) {
      env.NODE_OPTIONS = kept.join(' ');
    } else {
      delete env.NODE_OPTIONS;
    }
  }
  return {env, execArgv: withoutEnvProxyFlag(process.execArgv)};
}
