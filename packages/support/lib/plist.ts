import {build as plistBuild, buildBinary, parse as plistParse, parseBinary, type PlistValue} from 'plist';

import {fs} from './fs.js';
import {fromCfUidDeep, toBufferDeep, toBufferIfBinaryLike, toCfUidDeep} from './internal/index.js';
import log from './logger.js';
import {truncateString} from './util.js';

const BPLIST_IDENTIFIER = {
  BUFFER: Buffer.from('bplist00'),
  TEXT: 'bplist00',
};
// Integers beyond 2^53 would otherwise be parsed as bigint
const PARSE_OPTIONS = {bigint: false} as const;

/**
 * Parses a file in xml or binary format of plist
 *
 * @param plist - The plist file path
 * @param mustExist - If set to false, this method will return an empty object when the file doesn't exist
 * @param quiet - If set to false, the plist path will be logged in debug level
 * @returns Parsed plist as a JS object
 */
export async function parsePlistFile(plist: string, mustExist = true, quiet = true): Promise<object> {
  if (!(await fs.exists(plist))) {
    if (mustExist) {
      throw new Error(`Plist file doesn't exist: '${plist}'`);
    }
    if (!quiet) {
      log.debug(`Plist file '${plist}' does not exist. Returning an empty plist.`);
    }
    return {};
  }

  let obj: object;
  let type = 'xml';
  try {
    const plistContent = await fs.readFile(plist);
    obj = parsePlist(plistContent);
    if (BPLIST_IDENTIFIER.BUFFER.compare(plistContent, 0, BPLIST_IDENTIFIER.BUFFER.length) === 0) {
      type = 'binary';
    }
  } catch (err) {
    throw new Error(`Could not parse plist file '${plist}': ${(err as Error).message}`, {
      cause: err,
    });
  }

  if (!quiet) {
    log.debug(`Parsed plist file '${plist}' as ${type}`);
  }
  return obj;
}

/**
 * Updates a plist file with the given fields
 *
 * @param plist - The plist file path
 * @param updatedFields - The updated fields-value pairs
 * @param binary - If set to false, the file will be created as a xml plist
 * @param mustExist - If set to false, this method will update an empty plist
 * @param quiet - If set to false, the plist path will be logged in debug level
 */
export async function updatePlistFile(
  plist: string,
  updatedFields: object,
  binary = true,
  mustExist = true,
  quiet = true,
): Promise<void> {
  let obj: object;
  try {
    obj = await parsePlistFile(plist, mustExist);
  } catch (err) {
    throw new Error(`Could not update plist: ${(err as Error).message}`, {cause: err});
  }
  Object.assign(obj as Record<string, unknown>, updatedFields);
  const newPlist = binary ? createBinaryPlist(obj) : plistBuild(obj as PlistValue);
  try {
    await fs.writeFile(plist, newPlist);
  } catch (err) {
    throw new Error(`Could not save plist: ${(err as Error).message}`, {cause: err});
  }
  if (!quiet) {
    log.debug(`Wrote plist file '${plist}'`);
  }
}

/**
 * Creates a binary plist Buffer from an object
 *
 * @param data - The object to be turned into a binary plist
 * @returns Plist in the form of a binary buffer
 */
export function createBinaryPlist(data: object): Buffer {
  return Buffer.from(buildBinary(toCfUidDeep(data) as PlistValue));
}

/**
 * Parses a Buffer into an Object
 *
 * @param data - The buffer of a binary plist
 * @returns Array of parsed root objects (typically one element)
 */
export function parseBinaryPlist(data: Buffer): object[] {
  return [toBufferDeep(fromCfUidDeep(parseBinary(data, PARSE_OPTIONS))) as object];
}

/**
 * Creates a plist from an object
 *
 * @param object - The JS object to be turned into a plist
 * @param binary - Set it to true for a binary plist
 * @returns A buffer or a string depending on the binary parameter
 */
export function createPlist(object: object, binary: true): Buffer;
export function createPlist(object: object, binary?: false): string;
export function createPlist(object: object, binary = false): Buffer | string {
  return binary ? createBinaryPlist(object) : plistBuild(object as PlistValue);
}

/**
 * Parses a buffer or string into a JS object
 *
 * @param data - The plist as a string, Buffer, Uint8Array, or ArrayBuffer
 * @returns Parsed plist as a JS object
 * @throws Will throw an error if the plist type is unknown
 */
export function parsePlist(data: string | Buffer | Uint8Array | ArrayBuffer): object {
  if (typeof data === 'string') {
    return data.startsWith(BPLIST_IDENTIFIER.TEXT) ? parseBinaryPlistRoot(Buffer.from(data)) : parseTextPlist(data);
  }

  const binaryLikeData = toBufferIfBinaryLike(data);
  if (binaryLikeData) {
    return BPLIST_IDENTIFIER.BUFFER.compare(binaryLikeData, 0, BPLIST_IDENTIFIER.BUFFER.length) === 0
      ? parseBinaryPlistRoot(binaryLikeData)
      : parseTextPlist(binaryLikeData.toString());
  }

  throw new Error(`Unknown type of plist, data: ${truncateString(String(data as unknown), {length: 200})}`);
}

function parseTextPlist(data: string): object {
  const parsed = plistParse(data, PARSE_OPTIONS);
  // plist also reads any single word as an OpenStep string, and blank input as `{}`
  const text = data.trimStart();
  if (!text || (typeof parsed === 'string' && !text.startsWith('<'))) {
    throw new Error(`Not a plist, data: ${truncateString(data, {length: 200})}`);
  }
  return toBufferDeep(parsed) as object;
}

function parseBinaryPlistRoot(data: Buffer): object {
  const parsed = parseBinaryPlist(data);
  if (!parsed.length) {
    throw new Error(`Binary plist appears to be empty`);
  }
  return parsed[0];
}
