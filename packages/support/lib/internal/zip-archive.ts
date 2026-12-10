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

// One archive repeats the same path prefix for every absolute link, so the lookups are remembered.
interface FsLookup {
  lstat(target: string): Promise<Stats | null>;
  realpath(target: string): Promise<string | null>;
}

async function lookupStat(target: string): Promise<Stats | null> {
  try {
    return await lstat(target);
  } catch {
    return null;
  }
}

async function lookupRealpath(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}

function fsLookup(): FsLookup {
  const stats = new Map<string, Promise<Stats | null>>();
  const paths = new Map<string, Promise<string | null>>();
  return {
    lstat(target) {
      let pending = stats.get(target);
      if (!pending) {
        pending = lookupStat(target);
        stats.set(target, pending);
      }
      return pending;
    },
    realpath(target) {
      let pending = paths.get(target);
      if (!pending) {
        pending = lookupRealpath(target);
        paths.set(target, pending);
      }
      return pending;
    },
  };
}

// The same directory can be named with another spelling. The stored target uses the real path.
async function spelledAsRoot(candidate: string, realRoot: string, lookup: FsLookup): Promise<string> {
  if (candidate === realRoot || within(candidate, realRoot)) {
    return candidate;
  }
  // a path that cannot be resolved is not the source
  if ((await lookup.realpath(candidate)) === realRoot) {
    return realRoot;
  }
  return candidate;
}

// '..' is applied after a symlink is followed. A deep link to a short directory can leave the source
// while the text of the path still looks inside. The path a symlink resolves to has to stay inside too.
async function relativeTargetStaysInside(
  linkDir: string,
  realRoot: string,
  relativeTarget: string,
  lookup: FsLookup,
): Promise<boolean> {
  if (!within(linkDir, realRoot)) {
    return false;
  }
  let acc = linkDir;
  // Stored targets use `/`. On POSIX `\` is part of a file name, so it is not a separator.
  for (const part of relativeTarget.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      const parent = await spelledAsRoot(path.dirname(acc), realRoot, lookup);
      if (!within(parent, realRoot)) {
        return false;
      }
      acc = parent;
      continue;
    }
    const next = path.join(acc, part);
    const stats = await lookup.lstat(next);
    if (stats?.isSymbolicLink()) {
      const resolved = await lookup.realpath(next);
      if (resolved) {
        acc = await spelledAsRoot(resolved, realRoot, lookup);
        continue;
      }
      // a dangling link has no real path, so '..' applies to the path text
    }
    // a real directory or a missing name stays in the path text
    acc = next;
  }
  return within(acc, realRoot);
}

/** Real path where a link target lands inside the source, and the segments still to apply. */
interface RootLocation {
  base: string;
  rest: string[];
}

interface WalkStep {
  next: string;
  isDir: boolean;
}

// A missing name or a symlink inside the source stays in the stored target.
async function stepInside(acc: string, part: string, lookup: FsLookup): Promise<WalkStep | 'stop'> {
  const next = path.join(acc, part);
  const stats = await lookup.lstat(next);
  if (!stats || stats.isSymbolicLink()) {
    return 'stop';
  }
  return {next, isDir: stats.isDirectory()};
}

// A target that cannot be looked up is not known to be inside, and must not fail the archive.
async function stepOutside(acc: string, part: string, lookup: FsLookup): Promise<WalkStep | null> {
  const next = path.join(acc, part);
  const stats = await lookup.lstat(next);
  if (!stats) {
    return null;
  }
  if (!stats.isSymbolicLink()) {
    return {next, isDir: stats.isDirectory()};
  }
  const resolved = await lookup.realpath(next);
  const resolvedStats = resolved ? await lookup.lstat(resolved) : null;
  if (!resolved || !resolvedStats) {
    return null;
  }
  return {next: resolved, isDir: resolvedStats.isDirectory()};
}

// Follow real components until the path is inside the source. '..' on a real directory is applied,
// so a target that steps back out of the source stays absolute.
// A symlink inside the source, the segments after it, and a trailing '.', stay in `rest`.
async function pathInsideRoot(target: string, realRoot: string, lookup: FsLookup): Promise<RootLocation | null> {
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
      acc = await spelledAsRoot(path.dirname(acc), realRoot, lookup);
      continue;
    }
    const step = within(acc, realRoot) ? await stepInside(acc, part, lookup) : await stepOutside(acc, part, lookup);
    if (step === null) {
      return null;
    }
    if (step === 'stop') {
      restAt = i;
      break;
    }
    acc = await spelledAsRoot(step.next, realRoot, lookup);
    accIsDir = step.isDir;
  }
  if (!within(acc, realRoot)) {
    return null;
  }
  return {base: acc, rest: parts.slice(restAt)};
}

async function symlinkTargetInRoot(
  absPath: string,
  linkPath: string,
  realRoot: string,
  lookup: FsLookup,
): Promise<string> {
  // The rewrite splits targets on `/`. On Windows `\` is the separator and a trailing `/` is not
  // `path.sep`, so the link text is stored as readlink returned it.
  if (isWindows()) {
    return linkPath;
  }
  // '..' is applied after a link is followed, so a relative target is stored as written
  if (!path.isAbsolute(linkPath)) {
    return linkPath;
  }
  const located = await pathInsideRoot(linkPath, realRoot, lookup);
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
  if (!(await relativeTargetStaysInside(path.dirname(absPath), realRoot, target, lookup))) {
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

async function populate(zip: ZipFile, output: Readable, srcPath: string, opts: ZipArchiveOptions): Promise<void> {
  const {level, pattern, ignore, exclude} = opts;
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
  const lookup = fsLookup();
  const linkTargetFor = (entryPath: string, linkPath: string) => symlinkTargetInRoot(entryPath, linkPath, root, lookup);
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
