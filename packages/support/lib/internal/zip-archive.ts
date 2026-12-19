import {createReadStream, type Stats} from 'node:fs';
import {lstat, readlink, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {pipeline, type Readable, Transform} from 'node:stream';

import picomatch from 'picomatch';
import {ZipFile} from 'yazl';

import {isWindows} from './platform.js';
import {SymlinkTargetMapper} from './symlink-target.js';
import {walk} from './walker.js';

export interface ZipArchiveOptions {
  /** Deflate level, 0 (store) to 9 (best compression) */
  level: number;
  /** Only add entries matching this glob (relative to the source folder; dot files are skipped unless the glob matches them) */
  pattern?: string;
  /** Skip entries matching any of these globs (dot files included) */
  ignore?: string[];
  /** Full path to a file that must not be added, e.g. the archive being written into the source folder */
  exclude?: string;
  /** Identity of an open file that must not be added, for when its path is not known */
  excludeFile?: {dev: number; ino: number};
}

/**
 * Creates a ZIP archive stream out of a file or the contents of a folder.
 * Symlinks below the source are stored as such. Any failure destroys the returned stream with the error.
 *
 * @param srcPath The full path to the source file or folder. A file is stored under its base name.
 * @param opts Compression and filtering options. The filters only apply to folders.
 */
export function createZipStream(srcPath: string, opts: ZipArchiveOptions): Readable {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  // `on`, as yazl may report several failures (e.g. one per vanished file)
  zip.on('error', (err) => output.destroy(err));
  void (async () => {
    try {
      await populate(zip, output, srcPath, opts);
    } catch (err) {
      output.destroy(err as Error);
    }
  })();
  return output;
}

/**
 * Creates a ZIP archive stream with a single entry compressed from the given stream.
 * The input is destroyed if the output is closed early, and any failure destroys the returned stream.
 * The input must provide bytes (buffers or strings), anything else fails the archive.
 *
 * @param input The entry contents
 * @param name The entry name inside the archive
 * @param opts Compression options
 */
export function createZipStreamFromReadable(input: Readable, name: string, opts: {level: number}): Readable {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  // yazl would fail with an uncaught error on anything but buffers
  const bytes = new Transform({
    writableObjectMode: true,
    transform(chunk: unknown, _encoding, next) {
      if (typeof chunk === 'string') {
        next(null, Buffer.from(chunk));
      } else if (ArrayBuffer.isView(chunk)) {
        next(null, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } else {
        next(new TypeError(`The entry stream must provide bytes, but got ${typeof chunk}`));
      }
    },
  });
  try {
    // Throws on an invalid entry name
    zip.addReadStream(bytes, name, {compressionLevel: opts.level});
  } catch (err) {
    // A pending failure of the input (e.g. a missing file) must not become an unhandled error
    input.on('error', () => {});
    input.destroy();
    throw err;
  }
  // The returned stream ends only after the input has been completely and successfully released,
  // so that a late failure of the input (e.g. while closing the file) is not lost
  const inputDone = new Promise<void>((resolve, reject) => {
    // oxlint-disable-next-line promise/prefer-await-to-callbacks -- completion of the whole input pipeline
    pipeline(input, bytes, (err) => (err ? reject(err) : resolve()));
  });
  // Never waited for if the archive is closed first
  // oxlint-disable-next-line promise/prefer-await-to-then
  inputDone.catch(() => {});
  const archive = new Transform({
    transform: (chunk, _encoding, next) => next(null, chunk),
    // oxlint-disable-next-line promise/prefer-await-to-then, promise/prefer-await-to-callbacks
    flush: (next) => void inputDone.then(() => next(), next),
  });
  // Fails the archive as soon as the input does, without waiting for its end
  // oxlint-disable-next-line promise/prefer-await-to-then
  inputDone.catch((err) => archive.destroy(err));
  zip.on('error', (err) => archive.destroy(err));
  pipeline(output, archive, () => {});
  // A finished input is left alone, so that the writable side of a duplex stays usable
  archive.once('close', () => !input.readableEnded && input.destroy());
  zip.end();
  return archive;
}

function toMode(stats: Stats): number {
  // File modes are not reliable on Windows
  return isWindows() && stats.isDirectory() ? 0o40755 : stats.mode & 0xffff;
}

async function addEntry(
  zip: ZipFile,
  output: Readable,
  absPath: string,
  name: string,
  stats: Stats,
  level: number,
  linkTargetFor?: (absPath: string, linkPath: string) => Promise<string>,
): Promise<void> {
  const common = {
    mtime: stats.mtime,
    mode: toMode(stats),
    // yazl cannot encode the extended timestamp before the Unix epoch
    forceDosTimestamp: stats.mtime.getTime() < 0,
  };
  if (stats.isDirectory()) {
    zip.addEmptyDirectory(name, common);
  } else if (stats.isSymbolicLink()) {
    const linkPath = await readlink(absPath);
    const target = linkTargetFor ? await linkTargetFor(absPath, linkPath) : linkPath;
    zip.addBuffer(Buffer.from(target), name, {...common, compress: false});
  } else if (stats.isFile()) {
    // Lazy, so only one file is open at a time (yazl API is callback-based)
    /* oxlint-disable promise/prefer-await-to-callbacks */
    zip.addReadStreamLazy(name, {...common, compressionLevel: level}, (cb) => {
      const input = createReadStream(absPath);
      // yazl does not listen to it, and files may vanish after the walk
      input.once('error', (err) => zip.emit('error', err));
      // Release the file if the consumer is gone before the entry is read
      const destroyInput = () => input.destroy();
      output.once('close', destroyInput);
      input.once('close', () => output.off('close', destroyInput));
      cb(null, input);
    });
    /* oxlint-enable promise/prefer-await-to-callbacks */
  }
}

function isSameFile(stats: Stats, file?: {dev: number; ino: number}): boolean {
  return Boolean(file) && stats.ino === file?.ino && stats.dev === file?.dev;
}

async function populate(zip: ZipFile, output: Readable, srcPath: string, opts: ZipArchiveOptions): Promise<void> {
  const {level, pattern, ignore, exclude, excludeFile} = opts;
  const resolved = path.resolve(srcPath);
  // The root is followed if it is a symlink, while the entries below it are not
  if (!(await stat(resolved)).isDirectory()) {
    // The link is stored at the archive root, away from its own folder, so its target is kept
    await addEntry(zip, output, resolved, path.basename(resolved), await lstat(resolved), level);
    zip.end();
    return;
  }

  const root = await realpath(resolved);
  // The walked paths are real ones, so the excluded file must be resolved the same way
  const excluded = exclude
    ? path.join(await realpath(path.dirname(path.resolve(exclude))), path.basename(exclude))
    : null;
  const isIncluded = pattern ? picomatch(pattern) : () => true;
  const isIgnored = ignore?.length ? picomatch(ignore, {dot: true}) : () => false;
  // Folders are matched both with and without the trailing slash, like `minimatch` does
  const matches = (isMatch: (name: string) => boolean, name: string, isDir: boolean) =>
    isMatch(name) || (isDir && isMatch(`${name}/`));
  const mapper = new SymlinkTargetMapper(root);
  const linkTargetFor = (entryPath: string, linkPath: string) => mapper.targetFor(entryPath, linkPath);
  for await (const {path: absPath, stats} of walk(root, {preserveSymlinks: true})) {
    if (output.destroyed) {
      return;
    }
    if (absPath === root || absPath === excluded || isSameFile(stats, excludeFile)) {
      continue;
    }
    const name = path.relative(root, absPath).split(path.sep).join('/');
    const isDir = stats.isDirectory();
    if (matches(isIncluded, name, isDir) && !matches(isIgnored, name, isDir)) {
      await addEntry(zip, output, absPath, name, stats, level, linkTargetFor);
    }
  }
  zip.end();
}
