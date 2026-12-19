import net from 'node:net';
import type {Duplex} from 'node:stream';

import type {NextFunction, Request, RequestHandler, Response} from 'express';

import {log} from '../logger.js';

/** Predicate over a raw `Host` header value. */
export type HostPredicate = (host: string | undefined) => boolean;

/**
 * Creates a predicate that decides whether a Host header value may access the server.
 *
 * An automation server without authentication is a classic DNS-rebinding target: once an
 * attacker-controlled hostname rebinds to the server's address, pages served from that
 * hostname can read and write the API same-origin. IP-literal and loopback hosts cannot
 * be rebound this way and are always allowed, as are hostnames passed in
 * `allowedHostnames` (e.g. the configured server address). Requests without a Host
 * header (HTTP/1.0 clients) are also allowed, but an empty Host header is not. Malformed
 * bracketed values are rejected.
 *
 * @param allowedHostnames - Extra hostnames to accept (case-insensitive; one trailing dot is ignored)
 * @returns Predicate over the raw `Host` header value
 */
export function createHostValidator(allowedHostnames: string[] = []): HostPredicate {
  const allowed = new Set(allowedHostnames.filter(Boolean).map((h) => normalizeAllowedHostname(h)));
  return (host: string | undefined): boolean => {
    if (host === undefined) {
      // HTTP/1.0 clients may omit Host; keep serving them.
      return true;
    }
    if (host === '') {
      return false;
    }
    const hostName = hostHeaderName(String(host));
    if (hostName === null) {
      return false;
    }
    const isLoopbackName =
      hostName === 'localhost' ||
      (hostName.endsWith('.localhost') && /^[a-z0-9_.-]+$/.test(hostName.slice(0, -'.localhost'.length)));
    return Boolean(net.isIP(hostName)) || isLoopbackName || allowed.has(hostName);
  };
}

/** Minimum interval between rejection warnings for one validator, in milliseconds. */
const WARNING_WINDOW_MS = 10_000;

interface WarningState {
  windowStart: number;
  suppressed: number;
}

/** Per-validator warning state, so HTTP and WebSocket rejections share one limit. */
const warningStates = new WeakMap<HostPredicate, WarningState>();

/**
 * Escapes a Host value for a single log line: JSON quoting handles C0 controls and quotes,
 * and C1 controls (U+0080-U+009F, which JSON.stringify leaves raw) are escaped explicitly.
 *
 * @param host - Raw `Host` header value
 * @returns Escaped, length-capped value
 */
function escapeHostForLog(host: string | undefined): string {
  return JSON.stringify(String(host ?? '').slice(0, 255)).replace(
    /[\u0080-\u009f]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Returns true when the Host header may access the server and logs a warning otherwise.
 *
 * The Express middleware and the native WebSocket upgrade path both need this decision, so
 * they share it rather than duplicating the check and its warning message. Rejection warnings
 * are rate-limited per validator so rejected traffic cannot flood the log.
 *
 * @param host - Raw `Host` header value
 * @param isAllowed - Predicate returned by {@linkcode createHostValidator}
 * @param subject - What is being rejected, for the warning message (e.g. "request")
 */
export function ensureAllowedHost(host: string | undefined, isAllowed: HostPredicate, subject: string): boolean {
  if (isAllowed(host === undefined ? undefined : String(host))) {
    return true;
  }
  const now = Date.now();
  let state = warningStates.get(isAllowed);
  if (!state) {
    state = {windowStart: -Infinity, suppressed: 0};
    warningStates.set(isAllowed, state);
  }
  if (now - state.windowStart >= WARNING_WINDOW_MS) {
    const suppressed = state.suppressed;
    state.windowStart = now;
    state.suppressed = 0;
    log.warn(
      `Rejected a ${subject} whose Host header ${escapeHostForLog(host)} is neither an IP ` +
        `address, a loopback name, nor an allowed hostname (possible DNS rebinding)` +
        (suppressed > 0 ? ` (${suppressed} similar warning(s) suppressed)` : ''),
    );
  } else {
    state.suppressed += 1;
  }
  return false;
}

/**
 * The W3C error body used for every rejected Host value.
 *
 * Built explicitly rather than through `getResponseForW3CError`, which includes
 * `value.stacktrace` from a fresh `Error`: that exposes absolute server paths in a response
 * a rebinding page can read, and allocates on every rejected request.
 */
export function invalidHostResponseBody(): Record<string, unknown> {
  return {value: {error: 'unknown error', message: 'Invalid Host header', stacktrace: ''}};
}

/**
 * Rejects requests whose Host header is neither an IP literal, a loopback name, nor one
 * of the explicitly allowed hostnames.
 *
 * @param isAllowed - Predicate built once by the caller and shared with the native upgrade path
 * @returns Express request handler
 */
export function rejectForeignHosts(isAllowed: HostPredicate): RequestHandler {
  return function hostHeaderValidation(req: Request, res: Response, next: NextFunction): void {
    if (ensureAllowedHost(req.headers.host, isAllowed, 'request')) {
      next();
      return;
    }
    // W3C defines no 403 error code, so only the body shape is W3C-compliant
    res.status(403).json(invalidHostResponseBody());
  };
}

/**
 * Rejects a WebSocket upgrade whose Host header is not allowed.
 *
 * The native upgrade path bypasses the Express middleware, so the response has to be
 * written to the raw socket.
 *
 * @param socket - The raw socket of the upgrade request
 */
export function rejectForeignHostUpgrade(socket: Duplex): void {
  const body = JSON.stringify(invalidHostResponseBody());
  // a rejected client may already be gone; never let the write surface as uncaught
  socket.on('error', () => {});
  const response =
    'HTTP/1.1 403 Forbidden\r\n' +
    'Content-Type: application/json\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    'Connection: close\r\n' +
    '\r\n' +
    body;
  // end() writes the response, but an upgraded socket is half-open and no longer tracked
  // by the server's idle timeout; destroy it once the response is flushed so a client that
  // never closes its side cannot pin the socket and its file descriptor.
  socket.end(response, () => socket.destroy());
}

/**
 * Extracts the hostname from a Host header value, handling bracketed IPv6 and ports.
 *
 * A bracketed value is only valid when it consists of `[<IPv6 literal>]` optionally
 * followed by `:<port>`. Anything else (an unterminated bracket, a non-IPv6 literal
 * inside the brackets, or trailing characters after the closing bracket) returns `null`,
 * so a malformed value can never shrink to a substring that matches an allowed hostname.
 * An unbracketed IPv6 literal is also rejected: a Host header has at most one colon
 * (the port separator), and without this check `::1:4723` would shrink to `::1` and be
 * accepted even though the value is not a valid Host header.
 *
 * A single trailing dot is stripped from non-bracketed names: `localhost.:4723` and
 * `myhost.local.:4723` are valid absolute-FQDN forms of an otherwise allowed host.
 */
function hostHeaderName(host: string): string | null {
  if (host.startsWith('[')) {
    const bracketEnd = host.indexOf(']');
    if (bracketEnd === -1) {
      return null;
    }
    const inner = host.slice(1, bracketEnd);
    const suffix = host.slice(bracketEnd + 1);
    if (inner.includes('%') || !net.isIPv6(inner) || (suffix !== '' && !/^:\d+$/.test(suffix))) {
      return null;
    }
    return inner.toLowerCase();
  }
  // Only one colon is possible without brackets: the port separator.
  const colon = host.indexOf(':');
  if (colon !== -1 && host.indexOf(':', colon + 1) !== -1) {
    return null;
  }
  return host.replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();
}

/**
 * Normalizes an allowlist entry. Unlike a Host header it carries no port and may be an
 * unbracketed IPv6 literal such as `::1`, which the port suffix rule in
 * {@linkcode hostHeaderName} would misread as `:`.
 *
 * @param host - Entry from `allowedHostnames`
 * @returns Normalized entry
 */
function normalizeAllowedHostname(host: string): string {
  return host.trim().replace(/\.$/, '').toLowerCase();
}
