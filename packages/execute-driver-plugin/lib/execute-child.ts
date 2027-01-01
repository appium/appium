import diagnosticsChannel from 'node:diagnostics_channel';
import {TLSSocket} from 'node:tls';
import {fileURLToPath} from 'node:url';
import {inspect, promisify} from 'node:util';
import vm from 'node:vm';

import {logger, util} from '@appium/support';

import type {DriverScriptMessageEvent, RunScriptResult, ScriptResult, ScriptResultError} from './types.js';
import {wrapHostBindingForVmContext} from './vm-host-binding.js';

const log = logger.getLogger('ExecuteDriver Child');
let send: (res: ScriptResult) => Promise<void>;

// duplicate defining these keys here so we don't need to re-load a huge appium
// dependency tree into memory just to run a wdio script
export const W3C_ELEMENT_KEY = util.W3C_WEB_ELEMENT_IDENTIFIER;
export const MJSONWP_ELEMENT_KEY = 'ELEMENT';

/** Longest message or stack, in characters, that is sent to the parent process for a script error */
const MAX_ERROR_LENGTH = 4096;
// the defaults of inspect would cut nested and long values
const LOG_INSPECT_LIMITS = {depth: 10, maxArrayLength: 1000, maxStringLength: 100_000};

const UNDICI_CONNECTED_CHANNEL = 'undici:client:connected';
const CERT_MISMATCH = 'The server certificate does not match the one Appium was started with';

/** Removes the certificate check. `sawPinnedConnection` is true after a matching handshake. */
export type CertificatePin = (() => void) & {sawPinnedConnection: () => boolean};

function connectedSocket(message: unknown): unknown {
  if (!message || typeof message !== 'object' || !('socket' in message)) {
    return undefined;
  }
  return message.socket;
}

/**
 * Closes every connection made by undici, which webdriverio sends its requests through, unless the
 * peer presents the certificate with the given fingerprint. A resumed session is accepted only when
 * that session was stored from a socket that presented it. undici publishes the connection after
 * the TLS handshake and before it writes any request to the socket.
 * @param fingerprint256 - SHA-256 fingerprint of the expected certificate
 * @returns a function that removes the check
 * @internal Exposed for tests
 */
export function pinServerCertificate(fingerprint256: string): CertificatePin {
  let pinned = false;
  // Sessions stored from a socket that presented the right certificate. A resumed handshake omits it.
  const trustedSessions = new Set<string>();
  const remember = (session: Buffer | undefined) => {
    if (session?.length) {
      trustedSessions.add(session.toString('base64'));
    }
  };
  const onConnected = (message: unknown) => {
    const socket = connectedSocket(message);
    // A throw here becomes an uncaught exception in the child. A missing socket is not a match.
    if (!(socket instanceof TLSSocket)) {
      return;
    }
    const actual = socket.getPeerCertificate().fingerprint256;
    if (!actual) {
      const resumed = socket.getSession();
      const resumedId = resumed?.length ? resumed.toString('base64') : undefined;
      // Accept a missing certificate only when this session was stored from a match.
      if (resumedId && trustedSessions.has(resumedId)) {
        return;
      }
      socket.destroy(new Error(CERT_MISMATCH));
      return;
    }
    if (actual === fingerprint256) {
      pinned = true;
      remember(socket.getSession());
      // TLS 1.3 tickets can arrive after the handshake.
      socket.on('session', remember);
      return;
    }
    socket.destroy(new Error(CERT_MISMATCH));
  };
  diagnosticsChannel.subscribe(UNDICI_CONNECTED_CHANNEL, onConnected);
  return Object.assign(() => diagnosticsChannel.unsubscribe(UNDICI_CONNECTED_CHANNEL, onConnected), {
    sawPinnedConnection: () => pinned,
  });
}

/**
 * Run the script in a VM.
 * @param eventParams - The driver script message event parameters
 * @returns Promise resolving to the run script result
 * @throws {TypeError}
 */
async function runScript(eventParams: DriverScriptMessageEvent): Promise<RunScriptResult> {
  const {driverOpts, script, timeoutMs, certFingerprint} = eventParams;
  if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs)) {
    throw new TypeError('Timeout parameter must be a number');
  }
  // strictSSL is off for this child. The check stays until this process exits, so a request
  // still open while the result is sent stays checked.
  const pin = certFingerprint ? pinServerCertificate(certFingerprint) : undefined;
  /**
   * set up fake logger
   */
  const logs: {error: any[]; warn: any[]; log: any[]} = {
    error: [],
    warn: [],
    log: [],
  };
  const consoleFns: {
    error: (...args: any[]) => void;
    warn: (...args: any[]) => void;
    log: (...args: any[]) => void;
  } = {
    error: wrapHostBindingForVmContext((...logMsgs) => logs.error.push(...logMsgs)),
    warn: wrapHostBindingForVmContext((...logMsgs) => logs.warn.push(...logMsgs)),
    log: wrapHostBindingForVmContext((...logMsgs) => logs.log.push(...logMsgs)),
  };

  const {attach} = await import('webdriverio');

  const driver = await attach(driverOpts);
  // attach() does not connect when the session already exists. The first request has to be checked
  // before the script runs, or a missing connection event would leave strictSSL off.
  if (pin) {
    await driver.status();
    if (!pin.sawPinnedConnection()) {
      throw new Error('The execute-driver child did not check the server certificate');
    }
  }
  const sandboxDriver = wrapHostBindingForVmContext(driver);
  const sandboxConsole = wrapHostBindingForVmContext(consoleFns);
  const sandboxSetTimeout = wrapHostBindingForVmContext(setTimeout);
  const sandboxClearTimeout = wrapHostBindingForVmContext(clearTimeout);

  // the line break keeps a trailing line comment in the script from hiding the closing brace
  const fullScript = `(async () => {${script}\n})();`;

  log.info('Running driver script in Node vm');

  // run the driver script, giving user access to the driver object, a fake console logger,
  // and standard setTimeout/clearTimeout functions. Each host value is proxied so
  // main-realm prototype metadata cannot be used to obtain the host `Function` (VM escape).
  let result = await vm.runInNewContext(
    fullScript,
    {
      driver: sandboxDriver,
      console: sandboxConsole,
      setTimeout: sandboxSetTimeout,
      clearTimeout: sandboxClearTimeout,
    },
    {timeout: timeoutMs, breakOnSigint: true},
  );

  result = coerceScriptResult(result);
  log.info('Successfully ensured driver script result is appropriate type for return');
  return {
    result,
    logs: {
      error: logs.error.map(toLogEntry),
      warn: logs.warn.map(toLogEntry),
      log: logs.log.map(toLogEntry),
    },
  };
}

/**
 * We can get any manner of crazy thing back from a vm executing untrusted
 * code. We might also get WebdriverIO objects that aren't suitable for JSON
 * response. So make sure we convert the things we know about to their
 * appropriate response format, and squash other weird things.
 *
 * @param obj - object to convert and sanitize
 * @return safely converted object
 * @internal Exposed for unit tests
 */
export function coerceScriptResult(obj: any): any {
  // first ensure obj is of a type that can be JSON encoded safely. This will
  // get rid of custom objects, functions, etc... and turn them into POJOs
  try {
    obj = JSON.parse(JSON.stringify(obj));
  } catch {
    log.warn(`Could not convert executeDriverScript to safe response. ${formatScriptResult(obj)}. Will make it null`);
    return null;
  }

  let res: any;

  // now we begin our recursive case options
  if (util.isPlainObject(obj)) {
    // if we have an object, it's either an element object or something else
    // webdriverio has no monadic object types other than element and driver,
    // and we don't want to allow special casing return of driver
    res = {};

    if (obj[MJSONWP_ELEMENT_KEY] || obj[W3C_ELEMENT_KEY]) {
      // if it's an element object, clear out anything that's not the key, and then return the
      // object. Note that if the element object contains only one element key type (MJSONWP or
      // W3C), keep it that way in our response. But if the element contains both key types
      // (because the client is being backwards compatible) then keep both keys in our response as
      // well.
      if (obj[MJSONWP_ELEMENT_KEY]) {
        res[MJSONWP_ELEMENT_KEY] = obj[MJSONWP_ELEMENT_KEY];
      }

      if (obj[W3C_ELEMENT_KEY]) {
        res[W3C_ELEMENT_KEY] = obj[W3C_ELEMENT_KEY];
      }
      return res;
    }

    // otherwise, recurse into the object
    for (const key of Object.keys(obj)) {
      res[key] = coerceScriptResult(obj[key]);
    }
    return res;
  }

  // also handle arrays
  if (Array.isArray(obj)) {
    return obj.map(coerceScriptResult);
  }

  // base case, if it's not an object or array, return straightaway
  return obj;
}

function formatScriptResult(value: any): string {
  try {
    return `Result was: ${JSON.stringify(value)}`;
  } catch (err: any) {
    return err.message.split('\n')[0];
  }
}

/**
 * Logs are sent to the parent process as JSON, so describe the values that JSON does not support,
 * e.g. a circular object or a BigInt, as text.
 */
function toLogEntry(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? value : JSON.parse(json);
  } catch {
    // handled below
  }
  try {
    // customInspect: false skips an inspect function defined by the script
    return inspect(value, {...LOG_INSPECT_LIMITS, customInspect: false});
  } catch {
    // the line above can still run code of the script, e.g. a Proxy trap, which may throw
    return 'The script logged a value that cannot be described';
  }
}

/**
 * Scripts can throw any value, not only an Error, so describe what was thrown in a form that can be
 * sent to the parent process.
 */
function toScriptResultError(error: unknown): ScriptResultError {
  const truncate = (value: string) => util.truncateString(value, {length: MAX_ERROR_LENGTH});
  try {
    const {message, stack} = Object(error);
    if (typeof message === 'string') {
      return {message: truncate(message), stack: typeof stack === 'string' ? truncate(stack) : undefined};
    }
    // customInspect: false skips an inspect function defined by the script
    return {message: truncate(typeof error === 'string' ? error : inspect(error, {customInspect: false}))};
  } catch {
    // the lines above can still run code of the script, e.g. a getter or a Proxy trap, which may throw
    return {message: 'The script threw a value that cannot be described'};
  }
}

/**
 * Entry point to runScript
 * @param eventParams - The driver script message event parameters
 */
async function main(eventParams: DriverScriptMessageEvent): Promise<void> {
  /**
   * keep the response of runScript
   */
  let res: ScriptResult;
  log.info('Parameters received from parent process');
  try {
    res = {success: await runScript(eventParams)};
    log.info('runScript success');
  } catch (error) {
    log.info('runScript error');
    res = {error: toScriptResultError(error)};
  }
  await send(res);
}

// ensure we're running this script in IPC mode
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && typeof process.send === 'function') {
  send = promisify(process.send).bind(process) as (res: ScriptResult) => Promise<void>;
  log.info('Running driver execution in child process');
  process.on('message', main);
}
