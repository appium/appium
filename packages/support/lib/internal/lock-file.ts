import {promisify} from 'node:util';

import {sleep} from 'asyncbox';
import * as _lockfile from 'lockfile';

import {isWindows} from './platform.js';

/**
 * On Windows, creating a lock file fails with EPERM instead of EEXIST while another process
 * is deleting it. A directory that cannot be written to also gives EPERM, so acquireLockFile()
 * gives up after this many consecutive EPERM errors. Seeing the lock held (EEXIST) resets the count.
 */
export const LOCK_EPERM_RETRIES = 10;

/** Delay in milliseconds before acquireLockFile() retries after an EPERM error. */
export const LOCK_EPERM_RETRY_DELAY_MS = 100;

const lockAsync = promisify(_lockfile.lock) as (lockfile: string, opts: {wait: number}) => Promise<void>;

/** Outcome of one attempt to take a lock file. */
interface LockAttempt {
  /** Why the attempt failed; undefined if the lock was taken. */
  error?: NodeJS.ErrnoException;
  /** True if the lock file already existed, i.e. someone else held the lock. */
  wasHeld: boolean;
}

/**
 * Takes the lock for getLockFileGuard(), retrying on EPERM (Windows only) and, if `tryRecovery`
 * is set, removing a stale lock once and starting over with a fresh timeout.
 *
 * @param startedAt - When the guard started waiting, for the failure message
 * @throws {Error} If the lock cannot be taken
 */
export async function acquireLockFile(
  lockFile: string,
  timeout: number,
  tryRecovery: boolean,
  startedAt: number,
): Promise<void> {
  const deadline = Date.now() + timeout * 1000;
  let epermRetries = 0;
  for (;;) {
    const {error, wasHeld} = await attemptLockFile(lockFile, deadline);
    if (!error) {
      return;
    }
    if (wasHeld) {
      // The lock is merely held, so only consecutive EPERM errors count against the retries
      epermRetries = 0;
    }
    if (error.code === 'EPERM' && isWindows() && epermRetries < LOCK_EPERM_RETRIES && Date.now() < deadline) {
      // The previous holder may be deleting the lock file right now. Wait no longer than the
      // time that is left, and do not try again once it is up.
      await sleep(Math.min(LOCK_EPERM_RETRY_DELAY_MS, deadline - Date.now()));
      if (Date.now() < deadline) {
        epermRetries++;
        continue;
      }
    } else if (error.code === 'EEXIST' && tryRecovery) {
      _lockfile.unlockSync(lockFile);
      return await acquireLockFile(lockFile, timeout, false, startedAt);
    }
    throw lockFailureError(lockFile, startedAt, error, epermRetries);
  }
}

/**
 * Makes one attempt to take the lock: creates the lock file, or, if someone else holds it
 * (possibly grabbed it between us checking and locking), waits until `deadline` for its release.
 */
async function attemptLockFile(lockFile: string, deadline: number): Promise<LockAttempt> {
  try {
    _lockfile.lockSync(lockFile);
    return {wasHeld: false};
  } catch (e) {
    const error = e as NodeJS.ErrnoException;
    if (error.code !== 'EEXIST') {
      return {error, wasHeld: false};
    }
  }
  try {
    await lockAsync(lockFile, {wait: Math.max(deadline - Date.now(), 0)});
    return {wasHeld: true};
  } catch (e) {
    return {error: e as NodeJS.ErrnoException, wasHeld: true};
  }
}

/** Builds the error getLockFileGuard() throws when the lock cannot be taken. */
function lockFailureError(
  lockFile: string,
  startedAt: number,
  cause: NodeJS.ErrnoException,
  epermRetries: number,
): Error {
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  const epermNote =
    cause.code === 'EPERM' && epermRetries > 0 ? ` (EPERM persisted through ${epermRetries} retries)` : '';
  return new Error(
    `Could not acquire lock on '${lockFile}' after ${elapsed}s${epermNote}. Original error: ${cause.message}`,
    {cause},
  );
}
