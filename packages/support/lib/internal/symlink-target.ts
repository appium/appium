import {type Stats} from 'node:fs';
import {lstat, realpath} from 'node:fs/promises';
import path from 'node:path';

import {isWindows} from './platform.js';

/**
 * Rewrites an absolute symlink that stays inside the source into a relative target.
 * One archive repeats the same path prefix, so the lookups are remembered here.
 */
export class SymlinkTargetMapper {
  private readonly stats = new Map<string, Promise<Stats | null>>();
  private readonly paths = new Map<string, Promise<string | null>>();

  /**
   * @param realRoot Real path of the source directory
   */
  constructor(private readonly realRoot: string) {}

  /**
   * Returns the target to store for one symlink.
   * A non-canonical `absPath` produces a wrong relative target.
   *
   * @param absPath Real path of the symlink entry inside `realRoot`
   * @param linkPath Raw `readlink` text of that entry
   * @returns The target stored in the archive
   */
  async targetFor(absPath: string, linkPath: string): Promise<string> {
    // The rewrite splits targets on `/`. On Windows `\` is the separator and a trailing `/` is not
    // `path.sep`, so the link text is stored as readlink returned it.
    if (isWindows()) {
      return linkPath;
    }
    // '..' is applied after a link is followed, so a relative target is stored as written
    if (!path.isAbsolute(linkPath)) {
      return linkPath;
    }
    const located = await this.pathInsideRoot(linkPath);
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
    if (!(await this.relativeTargetStaysInside(path.dirname(absPath), target))) {
      return linkPath;
    }
    return target;
  }

  private lstat(target: string): Promise<Stats | null> {
    let pending = this.stats.get(target);
    if (!pending) {
      pending = lookupStat(target);
      this.stats.set(target, pending);
    }
    return pending;
  }

  private realpath(target: string): Promise<string | null> {
    let pending = this.paths.get(target);
    if (!pending) {
      pending = lookupRealpath(target);
      this.paths.set(target, pending);
    }
    return pending;
  }

  // The same directory can be named with another spelling. The stored target uses the real path.
  private async spelledAsRoot(candidate: string): Promise<string> {
    const {realRoot} = this;
    if (candidate === realRoot || within(candidate, realRoot)) {
      return candidate;
    }
    // a path that cannot be resolved is not the source
    if ((await this.realpath(candidate)) === realRoot) {
      return realRoot;
    }
    return candidate;
  }

  // '..' is applied after a symlink is followed. A deep link to a short directory can leave the source
  // while the text of the path still looks inside. The path a symlink resolves to has to stay inside too.
  private async relativeTargetStaysInside(linkDir: string, relativeTarget: string): Promise<boolean> {
    const {realRoot} = this;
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
        const parent = await this.spelledAsRoot(path.dirname(acc));
        if (!within(parent, realRoot)) {
          return false;
        }
        acc = parent;
        continue;
      }
      const next = path.join(acc, part);
      const stats = await this.lstat(next);
      if (stats?.isSymbolicLink()) {
        const resolved = await this.realpath(next);
        if (resolved) {
          acc = await this.spelledAsRoot(resolved);
          continue;
        }
        // a dangling link has no real path, so '..' applies to the path text
      }
      // a real directory or a missing name stays in the path text
      acc = next;
    }
    return within(acc, realRoot);
  }

  // A missing name or a symlink inside the source stays in the stored target.
  private async stepInside(acc: string, part: string): Promise<WalkStep | 'stop'> {
    const next = path.join(acc, part);
    const stats = await this.lstat(next);
    if (!stats || stats.isSymbolicLink()) {
      return 'stop';
    }
    return {next, isDir: stats.isDirectory()};
  }

  // A target that cannot be looked up is not known to be inside, and must not fail the archive.
  private async stepOutside(acc: string, part: string): Promise<WalkStep | null> {
    const next = path.join(acc, part);
    const stats = await this.lstat(next);
    if (!stats) {
      return null;
    }
    if (!stats.isSymbolicLink()) {
      return {next, isDir: stats.isDirectory()};
    }
    const resolved = await this.realpath(next);
    const resolvedStats = resolved ? await this.lstat(resolved) : null;
    if (!resolved || !resolvedStats) {
      return null;
    }
    return {next: resolved, isDir: resolvedStats.isDirectory()};
  }

  // Follow real components until the path is inside the source. '..' on a real directory is applied,
  // so a target that steps back out of the source stays absolute.
  // A symlink inside the source, the segments after it, and a trailing '.', stay in `rest`.
  private async pathInsideRoot(target: string): Promise<RootLocation | null> {
    const {realRoot} = this;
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
        acc = await this.spelledAsRoot(path.dirname(acc));
        continue;
      }
      const step = within(acc, realRoot) ? await this.stepInside(acc, part) : await this.stepOutside(acc, part);
      if (step === null) {
        return null;
      }
      if (step === 'stop') {
        restAt = i;
        break;
      }
      // A file cannot be the source under another spelling, so it is not resolved again
      acc = step.isDir ? await this.spelledAsRoot(step.next) : step.next;
      accIsDir = step.isDir;
    }
    if (!within(acc, realRoot)) {
      return null;
    }
    return {base: acc, rest: parts.slice(restAt)};
  }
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

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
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
