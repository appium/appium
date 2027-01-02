import type {WriteStream} from 'node:fs';
import {createServer, isIPv6, Socket, type AddressInfo} from 'node:net';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

import type {HTTPHeaders} from '@appium/types';
import axios, {AxiosError, type Method, type RawAxiosRequestConfig} from 'axios';

import {fs} from './fs.js';
import {
  closeStream,
  DEFAULT_FILE_FIELD_NAME,
  DEFAULT_TIMEOUT_MS,
  redactUrl,
  sanitizeHttpError,
  toAxiosAuth,
  uploadFileToHttp,
} from './internal/index.js';
import log from './logger.js';
import {Timer} from './timing.js';
import {isPlainObject, toReadableSizeString} from './util.js';

/**
 * Close codes defined by RFC 6455, section 7.4.1 (https://www.rfc-editor.org/rfc/rfc6455#section-7.4.1)
 * and the IANA registry (https://www.iana.org/assignments/websocket/websocket.xhtml#close-code-number).
 * RESERVED, NO_STATUS_RECEIVED, ABNORMAL_CLOSURE and TLS_HANDSHAKE are reported by close events
 * but must not be sent in a close frame.
 */
export const WebSocketCloseCode = {
  NORMAL_CLOSURE: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  UNSUPPORTED_DATA: 1003,
  RESERVED: 1004,
  NO_STATUS_RECEIVED: 1005,
  ABNORMAL_CLOSURE: 1006,
  INVALID_PAYLOAD: 1007,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  MANDATORY_EXTENSION: 1010,
  INTERNAL_ERROR: 1011,
  SERVICE_RESTART: 1012,
  TRY_AGAIN_LATER: 1013,
  BAD_GATEWAY: 1014,
  TLS_HANDSHAKE: 1015,
} as const;
// RFC 6455, section 7.4.2: https://www.rfc-editor.org/rfc/rfc6455#section-7.4.2
export const MIN_APPLICATION_CLOSE_CODE = 3000;
export const MAX_APPLICATION_CLOSE_CODE = 4999;

/** Common options for {@linkcode uploadFile} and {@linkcode downloadFile}. */
export interface NetOptions {
  /** Whether to log the actual download performance (e.g. timings and speed). Defaults to true. */
  isMetered?: boolean;
  /** Authentication credentials */
  auth?: AuthCredentials;
}

/** Basic auth credentials; used by {@linkcode NetOptions}. */
export interface AuthCredentials {
  /** Non-empty user name (or use `username` for axios-style) */
  user?: string;
  /** Non-empty password (or use `password` for axios-style) */
  pass?: string;
  username?: string;
  password?: string;
}

/** Specific options for {@linkcode downloadFile}. */
export interface DownloadOptions extends NetOptions {
  /** Request timeout in milliseconds; defaults to {@linkcode DEFAULT_TIMEOUT_MS} */
  timeout?: number;
  /** Request headers mapping */
  headers?: Record<string, unknown>;
}

/** Options for {@linkcode uploadFile} when the remote uses the `http(s)` protocol. */
export interface HttpUploadOptions extends NetOptions {
  /** Additional request headers */
  headers?: HTTPHeaders;
  /** HTTP method for file upload. Defaults to 'POST'. */
  method?: Method;
  /** Request timeout in milliseconds; defaults to {@linkcode DEFAULT_TIMEOUT_MS} */
  timeout?: number;
  /**
   * Name of the form field containing the file. Any falsy value uses non-multipart upload.
   * Defaults to 'file'.
   */
  fileFieldName?: string;
  /**
   * Additional form fields. Only considered if `fileFieldName` is set.
   * `Buffer` values are not supported - native FormData always sends a `Blob`/`Buffer` value
   * as a file attachment, not a plain field; pass a `string` instead, or a `Blob` if a file
   * attachment is actually intended.
   */
  formFields?: Record<string, unknown> | [string, unknown][];
}

type HttpRemoteUri = `http://${string}` | `https://${string}`;

/**
 * Formats a hostname for interpolation into a URL authority.
 *
 * Brackets bare IPv6 literals; leaves IPv4 addresses, DNS names, and already-bracketed
 * hosts unchanged. This does not validate or normalize the hostname or a complete URL.
 *
 * @param hostname - Hostname without a scheme, port, or path
 * @returns Hostname with brackets if it is a bare IPv6 literal
 */
export function formatHostnameForUrl(hostname: string): string {
  return isIPv6(hostname) ? `[${hostname}]` : hostname;
}

const DEFAULT_PORT_CHECK_HOST = '127.0.0.1';
const DEFAULT_PORT_CHECK_TIMEOUT_MS = 400;
const MAX_PORT = 65535;

/** Status of a TCP port as reported by {@linkcode checkPortStatus}. */
export type PortStatus = 'open' | 'closed';

/** Options for {@linkcode checkPortStatus}. */
export interface PortCheckOptions {
  /** Host to probe. Defaults to `127.0.0.1` */
  host?: string;
  /** Connection timeout per probe in milliseconds. Defaults to 400 */
  timeoutMs?: number;
}

/** Options for {@linkcode getFreePort}. */
export interface FreePortOptions extends PortCheckOptions {
  /**
   * Host to bind to if `port` is omitted (defaults to all interfaces),
   * or to probe otherwise (defaults to `127.0.0.1`)
   */
  host?: string;
  /** A single port, or an inclusive `[startPort, endPort]` range to try in order. Defaults to any OS-assigned port */
  port?: number | [startPort: number, endPort: number];
}

/**
 * Checks whether something accepts TCP connections on the given port.
 *
 * `open` means a service is listening; `closed` means the connection was refused
 * or timed out.
 *
 * @param port - Port to probe
 * @param options - Probe options
 * @throws {RangeError} If the port is not an integer in 1..65535
 * @throws {Error} If the socket fails for any reason other than a refused connection or a timeout
 */
export async function checkPortStatus(
  port: number,
  {host = DEFAULT_PORT_CHECK_HOST, timeoutMs = DEFAULT_PORT_CHECK_TIMEOUT_MS}: PortCheckOptions = {},
): Promise<PortStatus> {
  if (!isValidPort(port)) {
    throw new RangeError(`Invalid port ${port}`);
  }
  return await new Promise<PortStatus>((resolve, reject) => {
    const socket = new Socket();
    let status: PortStatus = 'closed';
    let error: Error | undefined;
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      status = 'open';
      socket.destroy();
    });
    socket.once('timeout', () => socket.destroy());
    socket.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNREFUSED') {
        error = err;
      }
    });
    socket.once('close', () => (error ? reject(error) : resolve(status)));
    socket.connect(port, host);
  });
}

/** Thrown by {@linkcode getFreePort} when every requested port is in use. */
export class NoFreePortError extends Error {
  /**
   * @param startPort - First port of the scanned range
   * @param endPort - Last port of the scanned range
   */
  constructor(
    readonly startPort: number,
    readonly endPort: number,
  ) {
    super(`No free port available in range ${startPort}..${endPort}`);
    this.name = 'NoFreePortError';
  }
}

/**
 * Finds a free port.
 *
 * Without `port` the OS picks the port (by binding to port 0). Otherwise the given port, or the
 * ports of the given range in order, are probed with {@linkcode checkPortStatus} and the first
 * one that nothing is listening on is returned.
 * The port may be taken by another process after this call returns.
 *
 * @param options - Bind options, or probe options if `port` is given; `timeoutMs` applies to each probe
 * @returns A port number that was free at the time of the call
 * @throws {RangeError} If the port or range is invalid
 * @throws {NoFreePortError} If every requested port is in use
 * @throws {Error} If binding or probing fails, see {@linkcode checkPortStatus}
 */
export async function getFreePort({host, timeoutMs, port}: FreePortOptions = {}): Promise<number> {
  if (port === undefined) {
    return await listenOnAnyPort(host);
  }
  const [startPort, endPort] = Array.isArray(port) ? port : [port, port];
  if (!isValidPort(startPort) || !isValidPort(endPort) || startPort > endPort) {
    throw new RangeError(`Invalid port range ${startPort}..${endPort}`);
  }
  for (let candidate = startPort; candidate <= endPort; candidate++) {
    if ((await checkPortStatus(candidate, {host, timeoutMs})) === 'closed') {
      return candidate;
    }
  }
  throw new NoFreePortError(startPort, endPort);
}

/** Uploads the given file to a remote location via HTTP(S). */
export async function uploadFile(
  localPath: string,
  remoteUri: HttpRemoteUri,
  uploadOptions?: HttpUploadOptions,
): Promise<void>;
export async function uploadFile(
  localPath: string,
  remoteUri: string,
  uploadOptions?: HttpUploadOptions,
): Promise<void>;
export async function uploadFile(
  localPath: string,
  remoteUri: string,
  uploadOptions: HttpUploadOptions = {},
): Promise<void> {
  if (!(await fs.exists(localPath))) {
    throw new Error(`'${localPath}' does not exist or is not accessible`);
  }

  const {isMetered = true} = uploadOptions;
  let url: URL;
  try {
    url = new URL(remoteUri);
  } catch (err) {
    throw sanitizeHttpError(err);
  }
  const redactedUri = redactUrl(url);
  const {size} = await fs.stat(localPath);
  if (isMetered) {
    log.info(`Uploading '${localPath}' of ${toReadableSizeString(size)} size to '${redactedUri}'`);
  }
  const timer = new Timer().start();
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    const protocolDetail = url.host ? `Unsupported remote protocol '${url.protocol}'.` : 'Unsupported remote protocol.';
    throw new Error(
      `Cannot upload the file at '${localPath}' to '${redactedUri}'. ` +
        `${protocolDetail} ` +
        `Only http/https protocols are supported.`,
    );
  }
  // Matches uploadFileToHttp()'s own default: only an absent name becomes the multipart default,
  // so an explicitly falsy one (e.g. `null`) still means a raw body that needs Content-Length.
  const fileFieldName =
    uploadOptions.fileFieldName === undefined ? DEFAULT_FILE_FIELD_NAME : uploadOptions.fileFieldName;
  let effectiveUploadOptions: HttpUploadOptions = uploadOptions;
  if (!fileFieldName) {
    const existingHeaders = isPlainObject(uploadOptions.headers) ? uploadOptions.headers : {};
    const headersWithoutContentLength = Object.fromEntries(
      Object.entries(existingHeaders).filter(([name]) => name.toLowerCase() !== 'content-length'),
    );
    effectiveUploadOptions = {
      ...uploadOptions,
      headers: {
        ...headersWithoutContentLength,
        'Content-Length': size,
      },
    };
  }
  await uploadFileToHttp({localPath, url, options: effectiveUploadOptions, log});
  if (isMetered) {
    log.info(
      `Uploaded '${localPath}' of ${toReadableSizeString(size)} size in ` +
        `${timer.getDuration().asSeconds.toFixed(3)}s`,
    );
  }
}

/**
 * Downloads the given file via HTTP(S).
 *
 * @throws {Error} If download operation fails
 */
export async function downloadFile(
  remoteUrl: string,
  dstPath: string,
  downloadOptions: DownloadOptions = {},
): Promise<void> {
  const {isMetered = true, auth, timeout = DEFAULT_TIMEOUT_MS, headers} = downloadOptions;

  const requestOpts: RawAxiosRequestConfig = {
    url: remoteUrl,
    responseType: 'stream',
    timeout,
  };
  const axiosAuth = toAxiosAuth(auth);
  if (axiosAuth) {
    requestOpts.auth = axiosAuth;
  }
  if (isPlainObject(headers)) {
    requestOpts.headers = headers as RawAxiosRequestConfig['headers'];
  }

  const timer = new Timer().start();
  let responseStream: Readable | undefined;
  let writer: WriteStream | undefined;
  let destinationOpened = false;
  try {
    const response = await axios(requestOpts);
    responseStream = response.data as Readable;
    // opening the file first would leave an empty destination behind when the request fails
    writer = fs.createWriteStream(dstPath);
    writer.once('open', () => {
      destinationOpened = true;
    });
    // The HTTP stream detects truncated transfers. Axios may decompress the body,
    // so the saved size cannot be compared with the wire Content-Length.
    await pipeline(responseStream, writer);
  } catch (err) {
    responseStream?.destroy();
    if (err instanceof AxiosError) {
      const errorResponseStream = err.response?.data as Partial<Readable> | undefined;
      if (errorResponseStream && typeof errorResponseStream.destroy === 'function') {
        errorResponseStream.destroy();
      }
    }
    if (writer) {
      await closeStream(writer);
      if (destinationOpened) {
        // Never recursively remove a caller-supplied path, including one that failed to open.
        await fs.unlink(dstPath).catch((cleanupError) => {
          log.warn(`Cannot remove incomplete download at '${dstPath}': ${cleanupError}`);
        });
      }
    }
    const sanitizedCause = sanitizeHttpError(err);
    const message = sanitizedCause instanceof Error ? sanitizedCause.message : String(sanitizedCause);
    // oxlint-disable-next-line eslint/preserve-caught-error -- attach sanitized copy to avoid leaking raw axios credentials/headers
    throw new Error(`Cannot download the file from ${redactUrl(remoteUrl)}: ${message}`, {cause: sanitizedCause});
  }

  const {size} = await fs.stat(dstPath);
  if (isMetered) {
    const secondsElapsed = timer.getDuration().asSeconds;
    log.debug(
      `${redactUrl(remoteUrl)} (${toReadableSizeString(size)}) ` +
        `has been downloaded to '${dstPath}' in ${secondsElapsed.toFixed(3)}s`,
    );
    if (secondsElapsed >= 2) {
      const bytesPerSec = Math.floor(size / secondsElapsed);
      log.debug(`Approximate download speed: ${toReadableSizeString(bytesPerSec)}/s`);
    }
  }
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= MAX_PORT;
}

/** Asks the OS for a port by binding a temporary server to port 0. */
async function listenOnAnyPort(host?: string): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const {port} = server.address() as AddressInfo;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}
