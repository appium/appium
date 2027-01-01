import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {devNull} from 'node:os';

import {corpusFiles} from './integrity.mjs';

const root = new URL('../w3c/actions/', import.meta.url);
const ledger = 'review/review-status.json';

/** Check the lifecycle and decision chain without consulting Git. */
export function checkReview(review, pin, ids) {
  const {decisions, lifecycle, status} = review;
  assert.equal(status, lifecycle[decisions.length], 'review history length');
  assert.equal(review.specification, pin.url);
  assert.equal(review.sha256, pin.sha256);
  ids.sort();
  for (const [i, decision] of decisions.entries()) {
    const previous = decisions[i - 1];
    assert.equal(decision.from, lifecycle[i], 'decision source');
    assert.equal(decision.to, lifecycle[i + 1], 'decision target');
    assert.equal(decision.role, i ? 'acceptor' : 'independent-reviewer', 'decision role');
    assert.equal(decision.previous, previous?.id ?? null, 'previous decision');
    assert.equal(new Date(decision.date).toISOString(), decision.date.replace('Z', '.000Z'), 'UTC date');
    assert.deepEqual(decision.coveredIds, ids, 'decision coverage');
    if (previous) {
      assert.notEqual(decision.id, previous.id, 'duplicate decision');
      assert(decision.date > previous.date, 'decision chronology');
      assert.notEqual(reviewerId(decision.reviewer), reviewerId(previous.reviewer), 'separate acceptor');
    }
  }
}

/** Return a diagnostic for unavailable Git evidence. Contradictory evidence throws. */
export function checkHistory(review, acceptanceCommit) {
  const {decisions} = review;
  const history = [acceptanceCommit, decisions[1].reviewedCommit];
  try {
    checkSnapshots(review, history, true);
  } catch (err) {
    if (err instanceof GitUnavailable) {
      return err.message;
    }
    throw err;
  }
  return null;
}

/** Check a proposed transition against the local authoring branch, including pending decisions. */
export function checkCandidate(review) {
  let history;
  try {
    history = git('log', '--first-parent', '-2', '--format=%H', '--', ledger).trim().split('\n').filter(Boolean);
  } catch (err) {
    if (!review.decisions.length) {
      return;
    }
    throw err;
  }
  checkSnapshots(review, history, false);
}

function checkSnapshots(review, history, sealed) {
  const {decisions} = review;
  const depth = history.length ? readLedger(history[0]).decisions.length : 0;
  if (sealed) {
    assert.equal(depth, decisions.length, 'missing acceptance decision');
  }
  if (history.length > 1) {
    const prior = readLedger(history[1]);
    if (prior.corpusRevision === review.corpusRevision && prior.decisions.length) {
      assert.equal(depth, prior.decisions.length + 1, 'recorded history must advance');
    }
  }
  assert(depth <= decisions.length && decisions.length <= depth + 1, 'append one decision at a time');
  if (!decisions.length) {
    return;
  }

  const files = corpusFiles();
  const snapshots = new Map();
  const authors = new Set();
  for (const [i, decision] of decisions.entries()) {
    // A pending decision reviews HEAD. Once recorded, its immutable base is the recording commit's parent.
    const recording = history[depth - i - 1];
    assert(recording || i === depth, 'missing recording commit');
    const base = recording ? firstParent(recording) : git('rev-parse', 'HEAD').trim();
    assert.equal(decision.reviewedCommit, base, 'wrong reviewed commit');
    checkCommit(base);
    authors.add(git('show', '-s', '--format=%ae', base).trim().toLowerCase());
    if (typeof decision.reviewer === 'string') {
      assert(!authors.has(decision.reviewer.toLowerCase()), 'self approval');
    }
    snapshots.set(base, i);
    if (recording) {
      snapshots.set(recording, i + 1);
    }
  }
  for (const [sha, index] of snapshots) {
    checkSnapshot(sha, index, review, files, sealed && sha === history[0]);
  }
}

function reviewerId(reviewer) {
  return typeof reviewer === 'string' ? reviewer.toLowerCase() : reviewer.codexSessionId;
}

function git(...args) {
  return gitBytes(...args).toString('utf8');
}

class GitUnavailable extends Error {
  name = 'GitUnavailable';
}

function gitBytes(...args) {
  try {
    return execFileSync('git', ['--no-replace-objects', ...args], {
      cwd: root,
      // Candidate discovery uses git log, which otherwise follows local grafts even without replacements.
      env: {...process.env, GIT_NO_LAZY_FETCH: '1', GIT_GRAFT_FILE: devNull},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new GitUnavailable(err.message, {cause: err});
  }
}

function checkCommit(sha) {
  assert.equal(git('cat-file', '-t', sha).trim(), 'commit', 'expected commit object ' + sha);
}

function readLedger(sha) {
  checkCommit(sha);
  assert.match(git('ls-tree', '-z', sha, '--', ledger), /^100[0-7]{3} blob /, 'missing review ledger');
  return JSON.parse(blob(sha, ledger));
}

function firstParent(sha) {
  // The first parent immediately follows the tree in the raw commit, before any message or signature.
  const [, header] = git('cat-file', 'commit', sha).split('\n', 2);
  assert.match(header, /^parent [0-9a-f]{40}$/, 'missing first parent');
  const parent = header.slice('parent '.length);
  // Git applies the active shallow boundary even when the raw parent object is present.
  assert.equal(git('rev-parse', '--verify', sha + '^1').trim(), parent, 'inconsistent first parent');
  return parent;
}

function blob(sha, path) {
  return git('cat-file', 'blob', sha + ':./' + path);
}

function checkSnapshot(sha, depth, review, files, exact) {
  const status = review.lifecycle[depth];
  const entries = git('ls-tree', '-r', '-z', sha, '--', '.').split('\0').slice(0, -1);
  const paths = entries.map((entry) => {
    const path = entry.slice(entry.indexOf('\t') + 1);
    assert.match(entry, /^100[0-7]{3} blob /, 'expected regular corpus file ' + path);
    return path;
  });
  assert.deepEqual(paths.sort(), files, 'corpus files');
  for (const path of files) {
    if (exact) {
      const bytes = gitBytes('cat-file', 'blob', sha + ':./' + path);
      assert(bytes.equals(readFileSync(new URL(path, root))), 'accepted snapshot ' + path);
      continue;
    }
    const original = blob(sha, path);
    if (path === ledger) {
      assert.deepEqual(
        JSON.parse(original),
        {...review, status, decisions: review.decisions.slice(0, depth)},
        'decision history',
      );
      continue;
    }
    const current = readFileSync(new URL(path, root), 'utf8');
    if (path === 'requirements.json' || path.startsWith('expected/')) {
      const records = JSON.parse(current).map((record) => ({...record, status}));
      assert.deepEqual(JSON.parse(original), records, 'reviewed records ' + path);
    } else if (original !== current) {
      // Only the draft parent can predate the session identity format. Every
      // recorded snapshot, including the first review, must match byte for byte.
      assert(
        depth === 0 && review.decisions[0].reviewer.codexSessionId && isReviewerFormatUpgrade(path, original, current),
        'reviewed content ' + path,
      );
    }
  }
}

function isReviewerFormatUpgrade(path, original, current) {
  if (path === 'README.md') {
    return (
      current ===
      original.replace('(identity email)', '(identity email or [Codex session ID](../../README.md#review-policy))')
    );
  }
  if (path !== 'schema.json') {
    return false;
  }
  const schema = JSON.parse(current);
  const properties = schema.definitions.decision.properties;
  // Restore the legacy email branch for comparison. All other definitions,
  // including the complete vector and requirement schemas, must still match.
  properties.reviewer = properties.reviewer.oneOf?.[0];
  assert.deepEqual(schema, JSON.parse(original), 'reviewed content ' + path);
  return true;
}
