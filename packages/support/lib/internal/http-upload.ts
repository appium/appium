import {createReadStream, openAsBlob, type WriteStream} from 'node:fs';
import path from 'node:path';

import type {HTTPHeaders} from '@appium/types';
import axios, {
  AxiosError,
  type AxiosBasicCredentials,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
  type Method,
  type RawAxiosRequestConfig,
} from 'axios';
import mimeTypes from 'mime-types';

import {isPlainObject} from './plain-object.js';

export const DEFAULT_TIMEOUT_MS = 4 * 60 * 1000;
export const DEFAULT_FILE_FIELD_NAME = 'file';

const REDACTED = '<redacted>';
const SENSITIVE_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-amz-security-token',
  'private-token',
  'x-jfrog-art-api',
  'api-key',
  'x-access-token',
]);
const SENSITIVE_HEADER_PATTERN = /token|secret|api[_-]?key/i;
const SENSITIVE_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'x-amz-signature',
  'x-amz-security-token',
  'x-amz-credential',
  'token',
  'access_token',
  'auth_token',
  'api_key',
  'apikey',
  'sig',
  'signature',
  'secret',
  'password',
  'client_secret',
  'sas',
]);
const SENSITIVE_QUERY_PATTERN = /token|secret|api[_-]?key|signature|password/i;

export type AuthLike = {user?: string; pass?: string; username?: string; password?: string} | AxiosBasicCredentials;

/** The subset of the public `HttpUploadOptions` which the upload needs */
export interface HttpUploadParams {
  auth?: AuthLike;
  headers?: HTTPHeaders;
  method?: Method;
  timeout?: number;
  fileFieldName?: string;
  formFields?: Record<string, unknown> | [string, unknown][];
}

/** The logger methods used by the upload, passed in by the caller */
export interface HttpLog {
  debug: (...args: any[]) => void;
  info: (...args: any[]) => void;
}

/** Everything {@linkcode uploadFileToHttp} needs */
export interface HttpUploadRequest {
  localPath: string;
  url: URL;
  options: HttpUploadParams;
  log: HttpLog;
}

/**
 * Returns a URL string with embedded credentials and sensitive query parameter values redacted.
 * Fails closed for unparseable or scheme-less inputs containing `@`.
 */
export function redactUrl(url: URL | string): string {
  const raw = typeof url === 'string' ? url : url.href;
  try {
    const parsed = new URL(url);
    if (!parsed.host) {
      return redactFallbackUrl(raw);
    }
    const hadCredentials = Boolean(parsed.username || parsed.password);
    if (hadCredentials) {
      parsed.username = '';
      parsed.password = '';
    }
    const candidate = hadCredentials ? parsed.href : raw;
    const hashIdx = candidate.indexOf('#');
    const withoutHash = hashIdx === -1 ? candidate : candidate.slice(0, hashIdx);
    const hash = hashIdx === -1 ? '' : candidate.slice(hashIdx);
    const queryIdx = withoutHash.indexOf('?');
    if (queryIdx === -1) {
      return candidate;
    }
    const {value: redactedQuery, changed: queryChanged} = redactQueryString(withoutHash.slice(queryIdx + 1));
    if (!queryChanged) {
      return candidate;
    }
    return `${withoutHash.slice(0, queryIdx)}?${redactedQuery}${hash}`;
  } catch {
    return redactFallbackUrl(raw);
  }
}

/**
 * Returns a copy of an {@linkcode AxiosError} with redacted config/response headers and without
 * the raw `request` or `response.data` stream (which can hold authorization headers when inspected),
 * or a sanitized copy of a Node `ERR_INVALID_URL` error with its `input` redacted.
 * Other errors are returned unchanged.
 */
export function sanitizeHttpError(err: unknown): unknown {
  if (isInvalidUrlError(err)) {
    const rawInput = typeof err.input === 'string' || err.input instanceof URL ? String(err.input) : undefined;
    const sanitizedInput = rawInput !== undefined ? redactUrl(rawInput) : undefined;
    const sanitizedMessage =
      rawInput !== undefined && sanitizedInput !== undefined && err.message.includes(rawInput)
        ? err.message.replaceAll(rawInput, sanitizedInput)
        : err.message;
    const sanitized = new TypeError(sanitizedMessage) as TypeError & {code: string; input?: string};
    sanitized.code = 'ERR_INVALID_URL';
    if (sanitizedInput !== undefined) {
      sanitized.input = sanitizedInput;
    }
    if (err.stack) {
      sanitized.stack =
        rawInput !== undefined && sanitizedInput !== undefined && err.stack.includes(rawInput)
          ? err.stack.replaceAll(rawInput, sanitizedInput)
          : err.stack;
    }
    return sanitized;
  }
  if (!(err instanceof AxiosError)) {
    return err;
  }
  const sanitizedConfig = err.config
    ? (redactRequestOpts(err.config) as unknown as InternalAxiosRequestConfig)
    : undefined;
  const sanitizedResponse = err.response
    ? ({
        data: undefined,
        status: err.response.status,
        statusText: err.response.statusText,
        headers:
          err.response.headers && typeof err.response.headers === 'object'
            ? redactHeaders(err.response.headers as Record<string, unknown>)
            : {},
        config: sanitizedConfig,
      } as AxiosResponse)
    : undefined;
  const sanitized = new AxiosError(err.message, err.code, sanitizedConfig, undefined, sanitizedResponse);
  if (err.stack) {
    sanitized.stack = err.stack;
  }
  if (err.status !== undefined) {
    sanitized.status = err.status;
  }
  return sanitized;
}

/** Destroys the stream and waits until it is closed */
export async function closeStream(stream: WriteStream): Promise<void> {
  if (stream.closed) {
    return;
  }
  await new Promise<void>((resolve) => {
    stream.once('close', () => resolve());
    stream.destroy();
  });
}

/** Converts `user`/`pass` or `username`/`password` credentials to the axios format, or null if they are incomplete */
export function toAxiosAuth(auth: AuthLike | undefined): AxiosBasicCredentials | null {
  if (!auth || !isPlainObject(auth)) {
    return null;
  }

  const username = 'username' in auth ? auth.username : auth.user;
  const password = 'password' in auth ? auth.password : auth.pass;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return null;
  }
  return {username, password};
}

/** Uploads the file as a multipart form or a raw request body */
export async function uploadFileToHttp({localPath, url, options, log}: HttpUploadRequest): Promise<void> {
  const {
    method = 'POST',
    timeout = DEFAULT_TIMEOUT_MS,
    headers,
    auth,
    fileFieldName = DEFAULT_FILE_FIELD_NAME,
    formFields,
  } = options;
  const {href} = url;

  const requestOpts: RawAxiosRequestConfig = {
    url: href,
    method,
    timeout,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  };
  const axiosAuth = toAxiosAuth(auth);
  if (axiosAuth) {
    requestOpts.auth = axiosAuth;
  }
  if (fileFieldName) {
    // Native FormData/Blob; axios' Node adapter builds the multipart stream itself for any
    // spec-compliant FormData, so the `form-data` package is not needed.
    const form = new FormData();
    if (formFields) {
      let pairs: [string, unknown][] = [];
      if (Array.isArray(formFields)) {
        pairs = formFields as [string, unknown][];
      } else if (isPlainObject(formFields)) {
        pairs = Object.entries(formFields);
      }
      for (const [key, value] of pairs) {
        if (key.toLowerCase() === fileFieldName?.toLowerCase()) {
          continue;
        }
        if (typeof value === 'string' || value instanceof Blob) {
          form.append(key, value);
        } else if (Buffer.isBuffer(value)) {
          // Per the WHATWG FormData spec, appending a Blob always produces a *file* part
          // (`filename="blob"`) - unlike the old `form-data` package, which sent a Buffer as
          // a plain field. There is no native FormData API to send raw bytes as a non-file
          // field, so fail loud instead of silently changing the multipart classification.
          throw new TypeError(
            `formFields.${key}: Buffer values are not supported, because native FormData always sends ` +
              `them as file attachments rather than plain fields. Pass a string, or a Blob if a file ` +
              `attachment is actually intended.`,
          );
        } else {
          form.append(key, String(value));
        }
      }
    }
    // AWS S3 POST upload requires this to be the last field; do not move before formFields.
    const fileName = path.basename(localPath);
    const fileType = mimeTypes.lookup(fileName) || undefined;
    form.append(fileFieldName, await openAsBlob(localPath, {type: fileType}), fileName);
    if (isPlainObject(headers)) {
      requestOpts.headers = headers as RawAxiosRequestConfig['headers'];
    }
    requestOpts.data = form;
  } else {
    if (isPlainObject(headers)) {
      requestOpts.headers = headers;
    }
    // A plain stream, not a Blob: axios force-overwrites a Blob body's `Content-Type` to
    // `data.type || 'application/octet-stream'`, clobbering any caller-supplied header.
    requestOpts.data = createReadStream(localPath);
  }
  log.debug(
    `Performing ${method} to ${redactUrl(url)} with options (excluding data): ` +
      JSON.stringify(redactRequestOpts(requestOpts)),
  );

  try {
    const {status, statusText} = await axios(requestOpts);
    log.info(`Server response: ${status} ${statusText}`);
  } catch (err) {
    throw sanitizeHttpError(err);
  }
}

function isSensitiveHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return SENSITIVE_HEADERS.has(lower) || SENSITIVE_HEADER_PATTERN.test(lower);
}

function isSensitiveQueryParam(name: string): boolean {
  const lower = name.toLowerCase();
  return SENSITIVE_QUERY_PARAMS.has(lower) || SENSITIVE_QUERY_PATTERN.test(lower);
}

function decodeQueryKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
}

function redactQueryString(query: string): {value: string; changed: boolean} {
  if (!query) {
    return {value: query, changed: false};
  }
  let changed = false;
  const redacted = query
    .split('&')
    .map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) {
        return part;
      }
      const key = part.slice(0, eqIdx);
      if (isSensitiveQueryParam(decodeQueryKey(key))) {
        changed = true;
        return `${key}=${REDACTED}`;
      }
      return part;
    })
    .join('&');
  return {value: redacted, changed};
}

function redactFallbackUrl(raw: string): string {
  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+.-]*:\/\/)(.*)$/.exec(raw);
  const prefix = schemeMatch ? schemeMatch[1] : '';
  let rest = schemeMatch ? schemeMatch[2] : raw;

  const atIdx = rest.lastIndexOf('@');
  if (atIdx !== -1) {
    rest = rest.slice(atIdx + 1);
  }

  const hashIdx = rest.indexOf('#');
  const withoutHash = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : rest.slice(hashIdx);
  const queryIdx = withoutHash.indexOf('?');
  if (queryIdx !== -1) {
    const {value: redactedQuery, changed} = redactQueryString(withoutHash.slice(queryIdx + 1));
    if (changed) {
      rest = `${withoutHash.slice(0, queryIdx)}?${redactedQuery}${hash}`;
    }
  }

  return `${prefix}${rest}`;
}

function redactHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  const entries =
    typeof (headers as {toJSON?: () => unknown}).toJSON === 'function'
      ? Object.entries((headers as {toJSON: () => Record<string, unknown>}).toJSON())
      : Object.entries(headers);
  return Object.fromEntries(entries.map(([name, value]) => [name, isSensitiveHeader(name) ? REDACTED : value]));
}

function redactRequestOpts(requestOpts: RawAxiosRequestConfig): Record<string, unknown> {
  const redacted: Record<string, unknown> = {...requestOpts};
  delete redacted.data;
  if (typeof redacted.url === 'string') {
    redacted.url = redactUrl(redacted.url);
  }
  if ('auth' in redacted) {
    redacted.auth = REDACTED;
  }
  if (redacted.headers && typeof redacted.headers === 'object') {
    redacted.headers = redactHeaders(redacted.headers as Record<string, unknown>);
  }
  return redacted;
}

function isInvalidUrlError(err: unknown): err is TypeError & {code: 'ERR_INVALID_URL'; input?: unknown} {
  return err instanceof Error && (err as {code?: unknown}).code === 'ERR_INVALID_URL';
}
