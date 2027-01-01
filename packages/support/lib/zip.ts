import nodeFs from 'node:fs';
import path from 'node:path';
import stream from 'node:stream';
import {pipeline} from 'node:stream/promises';

import type * as yauzl from 'yauzl';

import {fs} from './fs.js';
import {
  createBase64EncodeStream,
  createOpenReadStream,
  createZipStream,
  createZipStreamFromReadable,
  extractZipStream,
  openZip,
  type OpenReadStreamFn,
  processYauzlEntriesSequentially,
  toEntryFileName,
  ZipEntryWriter,
  ZipExtractor,
  type ZipExtractorOptions,
} from './internal/index.js';

export {ZipStreamUnsupportedError} from './internal/index.js';
import log from './logger.js';
import {Timer} from './timing.js';
import {GiB, isSubPath, toReadableSizeString} from './util.js';

const ZIP_MAGIC = 'PK';

export interface ExtractAllOptions {
  /**
   * The encoding of file names that are not flagged as UTF-8 by the archive.
   * It is `utf8` by default, which is what ZIP archives created on MacOS usually contain.
   * Only needs to be set if the archive does not comply to the standards, which leads to
   * corrupted file names after extraction. Legacy `cp437` names are not supported.
   */
  fileNamesEncoding?: BufferEncoding;
  /**
   * The number of files written to the disk at the same time (4 by default, at most 64).
   * Folders, big entries and links are always processed one by one.
   */
  concurrency?: number;
}

export interface ExtractStreamOptions {
  /**
   * The encoding of file names that are not flagged as UTF-8 by the archive.
   * It is `utf8` by default, which is what ZIP archives created on MacOS usually contain.
   */
  fileNamesEncoding?: BufferEncoding;
  /**
   * The number of files written to the disk at the same time (4 by default, at most 64).
   * Folders, big entries and links are always processed one by one.
   */
  concurrency?: number;
}

export interface ZipEntry {
  /** The actual entry instance */
  entry: yauzl.Entry;
  /**
   * Async function which accepts the destination folder path
   * and extracts this entry into it.
   */
  extractEntryTo: (destDir: string) => Promise<void>;
}

export interface ZipOptions {
  /** Whether to encode the resulting archive to a base64-encoded string */
  encodeToBase64?: boolean;
  /** Whether to log the actual zipping performance */
  isMetered?: boolean;
  /**
   * The maximum size of the resulting archive in bytes.
   * This is set to 1GB by default, because Appium limits the maximum HTTP body size to 1GB.
   * Also, the NodeJS heap size must be enough to keep the resulting object
   * (usually this size is limited to 1.4 GB)
   */
  maxSize?: number;
  /**
   * The compression level.
   * The maximum level is 9 (the best compression, worst performance).
   * The minimum compression level is 0 (no compression).
   */
  level?: number;
}

export interface ZipCompressionOptions {
  /**
   * Compression level in range 0..9
   * (greater numbers mean better compression, but longer processing time)
   */
  level?: number;
}

export interface ZipSourceOptions {
  /** GLOB pattern for compression (picomatch syntax; `{01..03}` and `{10..14..2}` ranges are not expanded) */
  pattern?: string;
  /** The source root folder (the parent folder of the destination file by default) */
  cwd?: string;
  /**
   * The list of ignored patterns (picomatch syntax). Ranges like `{01..03}` are not expanded,
   * so such files would be included in the archive; list them explicitly instead.
   */
  ignore?: string[];
}

export interface ZipStreamSource {
  /** The contents of the only archive entry */
  stream: stream.Readable;
  /** The entry name inside the archive */
  name: string;
}

/**
 * Extract a ZIP archive from a stream (for example, a HTTP response) to a directory
 * while it is being received. Only stored and deflate entries are supported.
 * The same safety checks as in {@linkcode extractAllTo} apply.
 *
 * Entries are read from the local file headers like `bsdtar` does it. Permissions and symlinks,
 * which only exist in the central directory at the end of the archive, are applied after
 * all entries are written. The source is consumed completely and destroyed on failure.
 *
 * @param source The archive bytes
 * @param destDir The full path to the destination folder
 * @param opts Extraction options
 * @returns The total number of bytes read from the source
 * @throws {ZipStreamUnsupportedError} If the archive uses encryption or other compression methods
 * @throws {Error} If the source is not a valid or complete ZIP archive, or an entry is not safe to extract
 */
export async function extractStreamTo(
  source: stream.Readable | AsyncIterable<Uint8Array>,
  destDir: string,
  opts: ExtractStreamOptions = {},
): Promise<{archiveSize: number}> {
  try {
    if (!path.isAbsolute(destDir)) {
      throw new Error(`Target path '${destDir}' is expected to be absolute`);
    }
    await fs.mkdir(destDir, {recursive: true});
    const dir = await fs.realpath(destDir);
    return await extractZipStream(source, new ZipEntryWriter({dir, fs}), {...opts, log});
  } catch (err) {
    if (source instanceof stream.Readable) {
      source.destroy();
    }
    throw err;
  }
}

/**
 * Extract zipfile to a directory.
 *
 * Only stored and deflate entries are supported, and the CRC32 of every one of them is verified.
 * Resource-fork (`__MACOSX/`) and nameless entries are skipped. The same safety checks as in
 * {@linkcode extractStreamTo} apply.
 *
 * @param zipFilePath The full path to the source ZIP file
 * @param destDir The full path to the destination folder
 * @param opts Extraction options
 * @throws {ZipStreamUnsupportedError} If an entry is encrypted or uses another compression method
 * @throws {Error} If the archive is not valid, an entry is corrupted or not safe to extract
 */
export async function extractAllTo(zipFilePath: string, destDir: string, opts: ExtractAllOptions = {}): Promise<void> {
  if (!path.isAbsolute(destDir)) {
    throw new Error(`Target path '${destDir}' is expected to be absolute`);
  }

  await fs.mkdir(destDir, {recursive: true});
  const dir = await fs.realpath(destDir);
  const extractor = new ZipExtractor(
    zipFilePath,
    {...(opts as ExtractAllOptions & Partial<ZipExtractorOptions>), dir},
    fs,
  );
  await extractor.extract();
}

/**
 * Extract a single zip entry to a directory
 *
 * @private
 * @param zipFile The source ZIP stream
 * @param entry The entry instance
 * @param destDir The full path to the destination folder
 * @param openReadStream Reused bound opener (one per archive)
 */
export async function _extractEntryTo(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  destDir: string,
  openReadStream: OpenReadStreamFn = createOpenReadStream(zipFile),
): Promise<void> {
  const fileName = toEntryFileName(entry);
  const dstPath = path.resolve(destDir, fileName);
  if (!isSubPath(dstPath, destDir)) {
    throw new Error(`Out of bound path "${dstPath}" found while processing file ${fileName}`);
  }

  // The writer refuses to write through symlinks that leave the destination
  await fs.mkdirp(destDir);
  const writer = new ZipEntryWriter({dir: await fs.realpath(destDir), fs});
  await writer.detectNaming();
  await writer.write({
    fileName,
    mode: 0,
    isDir: fileName.endsWith('/'),
    isSymlink: false,
    openBody: async () => await openReadStream(entry),
  });
}

/**
 * Get entries for a zip folder
 *
 * @param zipFilePath The full path to the source ZIP file
 * @param onEntry Callback when entry is read.
 * The callback is expected to accept one argument of ZipEntry type.
 * The iteration through the source zip file will be terminated as soon as
 * the result of this function equals to `false`.
 */
export async function readEntries(
  zipFilePath: string,
  onEntry: (entry: ZipEntry) => boolean | void | Promise<boolean | void>,
): Promise<void> {
  const zipfile = await openZip(zipFilePath, {lazyEntries: true});
  const openReadStream = createOpenReadStream(zipfile);

  await processYauzlEntriesSequentially(zipfile, async (entry) => {
    const res = await onEntry({
      entry,
      extractEntryTo: async (destDir: string) => await _extractEntryTo(zipfile, entry, destDir, openReadStream),
    });
    return res === false ? false : undefined;
  });
}

/**
 * Converts contents of local directory to an in-memory .zip buffer
 *
 * @param srcPath The full path to the folder or file being zipped
 * @param opts Zipping options
 * @returns Zipped (and encoded if `encodeToBase64` is truthy)
 * content of the source path as memory buffer
 * @throws {Error} if there was an error while reading the source
 * or the source is too big
 */
export async function toInMemoryZip(srcPath: string, opts: ZipOptions = {}): Promise<Buffer> {
  if (!(await fs.exists(srcPath))) {
    throw new Error(`No such file or folder: ${srcPath}`);
  }

  const {isMetered = true, encodeToBase64 = false, maxSize = 1 * GiB, level = 9} = opts;
  const resultBuffers: Buffer[] = [];
  let resultBuffersSize = 0;
  let srcSize = 0;
  let sizeError: Error | null = null;
  const resultWriteStream = new stream.Writable({
    write(buffer: Buffer, _encoding: string, next: (err?: Error) => void) {
      resultBuffers.push(buffer);
      resultBuffersSize += buffer.length;
      if (maxSize > 0 && resultBuffersSize > maxSize) {
        sizeError = new Error(
          `The size of the resulting archive must not be greater than ${toReadableSizeString(maxSize)}`,
        );
        next(sizeError);
        return;
      }
      next();
    },
  });
  // Counts the raw archive size, as the output might be base64-encoded afterwards
  const sizeCounter = new stream.Transform({
    transform(chunk: Buffer, _encoding, next) {
      srcSize += chunk.length;
      next(null, chunk);
    },
  });
  const timer = isMetered ? new Timer().start() : null;
  try {
    await pipeline(
      createZipStream(srcPath, {level}),
      ...(isMetered ? [sizeCounter] : []),
      ...(encodeToBase64 ? [createBase64EncodeStream()] : []),
      resultWriteStream,
    );
  } catch (e) {
    throw e === sizeError ? e : new Error(`Failed to archive '${srcPath}': ${(e as Error).message}`);
  }

  if (timer) {
    log.debug(
      `Zipped ${encodeToBase64 ? 'and base64-encoded ' : ''}` +
        `'${path.basename(srcPath)}' ` +
        (srcSize ? `(${toReadableSizeString(srcSize)}) ` : '') +
        `in ${timer.getDuration().asSeconds.toFixed(3)}s ` +
        `(compression level: ${level})`,
    );
  }
  // Return the array of zip buffers concatenated into one buffer
  return Buffer.concat(resultBuffers);
}

/**
 * Verifies whether the given file is a valid ZIP archive
 *
 * @param filePath - Full path to the file
 * @throws {Error} If the file does not exist or is not a valid ZIP archive
 */
export async function assertValidZip(filePath: string): Promise<boolean> {
  if (!(await fs.exists(filePath))) {
    throw new Error(`The file at '${filePath}' does not exist`);
  }

  const {size} = await fs.stat(filePath);
  if (size < 4) {
    throw new Error(`The file at '${filePath}' is too small to be a ZIP archive`);
  }
  const fd = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(ZIP_MAGIC.length);
    await fs.read(fd, buffer, 0, ZIP_MAGIC.length, 0);
    const signature = buffer.toString('ascii');
    if (signature !== ZIP_MAGIC) {
      throw new Error(
        `The file signature '${signature}' of '${filePath}' ` +
          `is not equal to the expected ZIP archive signature '${ZIP_MAGIC}'`,
      );
    }
    return true;
  } finally {
    await fs.close(fd);
  }
}

/**
 * Creates an archive based on the given glob pattern, or from a single readable stream
 *
 * @param dst - The resulting archive path or a writable stream (ended when the archive is complete,
 * destroyed on failure). A file stream (`fs.WriteStream`) located inside `cwd` is excluded from the archive.
 * @param src - Source options, or a stream with the name of the only archive entry.
 * `cwd` is required for a folder source if `dst` is a stream.
 * @param opts - Compression options
 * @throws {Error} If there was an error while creating the archive
 */
export async function toArchive(
  dst: string | stream.Writable,
  src: ZipSourceOptions | ZipStreamSource = {},
  opts: ZipCompressionOptions = {},
): Promise<void> {
  const {level = 9} = opts;
  // Only a file stream has a path or a descriptor that is known to be local
  const fileStream = dst instanceof nodeFs.WriteStream ? dst : undefined;
  const dstPath = typeof dst === 'string' ? dst : fileStream?.path;
  const exclude = Buffer.isBuffer(dstPath) ? dstPath.toString() : dstPath;
  // A stream of an open file handle has no path
  const fd = (fileStream as {fd?: number | null} | undefined)?.fd;
  const excludeFile = typeof fd === 'number' ? statOpenFile(fd) : undefined;
  let archive: stream.Readable;
  try {
    if ('stream' in src) {
      archive = createZipStreamFromReadable(src.stream, src.name, {level});
    } else {
      const {pattern = '**/*', cwd = typeof dst === 'string' ? path.dirname(dst) : undefined, ignore = []} = src;
      if (!cwd) {
        throw new Error('The source folder must be set if the destination is a stream');
      }
      archive = createZipStream(cwd, {level, pattern, ignore, exclude, excludeFile});
    }
  } catch (err) {
    // Takes ownership of the destination, like on any other failure
    if (typeof dst !== 'string') {
      // A pending failure of the destination (e.g. a missing folder) must not become an unhandled error
      dst.on('error', () => {});
      dst.destroy();
    }
    throw err;
  }
  try {
    // The destination is opened last, so invalid arguments do not leave an empty file behind
    await pipeline(archive, typeof dst === 'string' ? fs.createWriteStream(dst) : dst);
  } catch (err) {
    // The archive might not be owned by the pipeline (e.g. the destination is already destroyed)
    // and its input might still fail later, which must not be left unhandled
    archive.on('error', () => {});
    archive.destroy();
    throw err;
  }
}

// Synchronous, so that no stream is left unwatched while waiting
function statOpenFile(fd: number): {dev: number; ino: number} | undefined {
  try {
    const {dev, ino} = nodeFs.fstatSync(fd);
    return {dev, ino};
  } catch {
    return undefined;
  }
}

export default {
  extractAllTo,
  readEntries,
  toInMemoryZip,
  assertValidZip,
  toArchive,
};
