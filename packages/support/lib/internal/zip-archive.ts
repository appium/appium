import {createReadStream, type Stats} from 'node:fs';
import {lstat, readlink, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import type {Readable} from 'node:stream';

import picomatch from 'picomatch';
import {ZipFile} from 'yazl';

import {isWindows} from './platform.js';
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

function toMode(stats: Stats): number {
  // File modes are not reliable on Windows
  return isWindows() && stats.isDirectory() ? 0o40755 : stats.mode & 0xffff;
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
}

// Other unzip tools resolve the stored text from the link. '..' that climbs out of the source stays absolute.
function relativeTargetStaysInside(linkDir: string, realRoot: string, relativeTarget: string): boolean {
  if (!within(linkDir, realRoot)) {
    return false;
  }
  const parts = [...path.relative(realRoot, linkDir).split(path.sep), ...relativeTarget.split(/[\\/]/)];
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (stack.length === 0) {
        return false;
      }
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return true;
}

/** Real path where a link target lands inside the source, and the segments still to apply. */
interface RootLocation {
  base: string;
  rest: string[];
}

// Follow real components until the path is inside the source. '..' on a real directory is applied,
// so a target that steps back out of the source stays absolute.
// A symlink inside the source, the segments after it, and a trailing '.', stay in `rest`.
async function pathInsideRoot(target: string, realRoot: string): Promise<RootLocation | null> {
  const root = path.parse(target).root;
  if (root !== path.parse(realRoot).root) {
    return null;
  }
  const parts = target
    .slice(root.length)
    .split(path.sep)
    .filter((part) => part.length > 0);
  let acc = root;
  let accIsDir = true;
  let restAt = parts.length;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '.') {
      // A trailing '.' on a file is ENOTDIR, so the stored target has to keep it
      if (i === parts.length - 1 && within(acc, realRoot)) {
        restAt = i;
        break;
      }
      continue;
    }
    if (part === '..') {
      // '..' after a file is not the parent directory
      if (!accIsDir) {
        if (!within(acc, realRoot)) {
          return null;
        }
        restAt = i;
        break;
      }
      acc = path.dirname(acc);
      continue;
    }
    const next = path.join(acc, part);
    if (within(acc, realRoot)) {
      // A missing name inside the source stays in `rest`, so a dangling link is still made relative
      const stats = await lstat(next).catch(() => null);
      if (!stats || stats.isSymbolicLink()) {
        restAt = i;
        break;
      }
      acc = next;
      accIsDir = stats.isDirectory();
      continue;
    }
    let stats: Stats;
    let resolved: string;
    // A target that cannot be looked up is not known to be inside, and must not fail the archive
    try {
      stats = await lstat(next);
      if (!stats.isSymbolicLink()) {
        acc = next;
        accIsDir = stats.isDirectory();
        continue;
      }
      resolved = await realpath(next);
      stats = await lstat(resolved);
    } catch {
      return null;
    }
    // The next component may be what enters the source
    acc = resolved;
    accIsDir = stats.isDirectory();
  }
  if (!within(acc, realRoot)) {
    return null;
  }
  return {base: acc, rest: parts.slice(restAt)};
}

async function symlinkTargetInRoot(absPath: string, linkPath: string, realRoot: string): Promise<string> {
  // '..' is applied after a link is followed, so a relative target is stored as written
  if (!path.isAbsolute(linkPath)) {
    return linkPath;
  }
  const located = await pathInsideRoot(linkPath, realRoot);
  // An absolute link outside the tree stays absolute, so other unzip tools still restore it
  if (!located) {
    return linkPath;
  }
  // `base` and the link directory are real paths, so `path.relative` does not drop a later '..'
  const relative = path.relative(path.dirname(absPath), located.base);
  const prefix = relative === '' ? [] : relative.split(path.sep);
  let target = [...prefix, ...located.rest].join('/') || '.';
  if (linkPath.endsWith(path.sep) && !target.endsWith('/')) {
    target += '/';
  }
  if (!relativeTargetStaysInside(path.dirname(absPath), realRoot, target)) {
    return linkPath;
  }
  return target;
}

async function addEntry(
  zip: ZipFile,
  output: Readable,
  absPath: string,
  name: string,
  stats: Stats,
  level: number,
  linkTargetFor: (absPath: string, linkPath: string) => Promise<string>,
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
    const target = await linkTargetFor(absPath, await readlink(absPath));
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

async function populate(zip: ZipFile, output: Readable, srcPath: string, opts: ZipArchiveOptions): Promise<void> {
  const {level, pattern, ignore, exclude} = opts;
  const resolved = path.resolve(srcPath);
  // The root is followed if it is a symlink, while the entries below it are not
  if (!(await stat(resolved)).isDirectory()) {
    // The link is stored at the archive root, away from its own folder, so its target is kept
    const keepTarget = async (_absPath: string, linkPath: string) => linkPath;
    await addEntry(zip, output, resolved, path.basename(resolved), await lstat(resolved), level, keepTarget);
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
  const linkTargetFor = (entryPath: string, linkPath: string) => symlinkTargetInRoot(entryPath, linkPath, root);
  for await (const {path: absPath, stats} of walk(root, {preserveSymlinks: true})) {
    if (output.destroyed) {
      return;
    }
    if (absPath === root || absPath === excluded) {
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
