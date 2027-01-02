import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const ledger = 'review/review-status.json';

/** Fetch just the Actions data at an immutable Appium commit into a new directory. */
export function fetchActions(commit, directory, lock) {
  assert.match(commit, /^[0-9a-f]{40}$/, 'expected a full distribution commit');
  const output = resolve(directory);
  mkdirSync(output);
  try {
    const repo = mkdtempSync(join(tmpdir(), 'actions-source-'));
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
      const git = (...args) =>
        execFileSync('git', ['--no-replace-objects', ...args], {
          cwd: repo,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      git('init', '--bare', '-q');
      git('remote', 'add', 'origin', 'https://github.com/appium/appium.git');
      git('fetch', '--depth=1', '--no-tags', '--filter=blob:none', 'origin', commit);
      assert.equal(git('rev-parse', 'FETCH_HEAD^{commit}').trim(), commit, 'distribution commit');
      const tree = commit + ':packages/driver-conformance/w3c/actions';
      for (const entry of git('ls-tree', '-r', '-z', tree).split('\0').slice(0, -1)) {
        assert.match(entry, /^100(644|755) blob [0-9a-f]{40}\t[a-zA-Z0-9._/-]+$/, 'unsafe archive entry');
        assert(
          !entry
            .split('\t')[1]
            .split('/')
            .some((part) => ['', '.', '..'].includes(part)),
          'unsafe path',
        );
      }
      const archive = join(repo, 'actions.tar');
      // The subtree archive omits the monorepo's LF attributes. Keep the pinned blob bytes.
      git('-c', 'core.autocrlf=false', 'archive', '--format=tar', '--output=' + archive, tree);
      execFileSync('tar', ['-xf', archive, '-C', output]);
    } finally {
      rmSync(repo, {recursive: true, force: true});
    }
    return loadActions(output, lock);
  } catch (error) {
    rmSync(output, {recursive: true, force: true});
    throw error;
  }
}

/** Read an offline export against an independently trusted lock. Never consult Git. */
export function loadActions(directory, lock) {
  const files = checkIntegrity(directory, lock);
  const read = (path) => {
    assert(files.has(path), 'missing ' + path);
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(files.get(path)));
  };
  const pin = read('specification.json');
  assert.equal(pin.url, 'https://www.w3.org/TR/2026/WD-webdriver2-20261223/', 'specification URL');
  assert.equal(pin.sha256, lock.specificationSha256, 'specification digest');
  const review = read(ledger);
  assert.equal(review.status, 'accepted', 'accepted corpus required');
  assert.equal(review.corpusRevision, lock.corpusRevision, 'corpus revision');

  const records = (path) => {
    const items = read(path);
    assert(Array.isArray(items) && items.length, 'missing records in ' + path);
    return items;
  };
  const requirements = records('requirements.json');
  const vectors = [...files.keys()].filter((path) => /^expected\/[^/]+\.json$/.test(path)).flatMap(records);
  assert(vectors.length, 'missing vectors');
  const ids = new Set();
  for (const record of [...requirements, ...vectors]) {
    assert(typeof record.id === 'string' && record.id.length, 'missing record ID');
    assert(!ids.has(record.id), 'duplicate ID ' + record.id);
    assert.equal(record.status, 'accepted', 'unaccepted record ' + record.id);
    ids.add(record.id);
  }
  const catalog = new Set(requirements.map(({id}) => id));
  for (const vector of vectors) {
    assert(Array.isArray(vector.requirements) && vector.requirements.length, 'missing requirement references');
    for (const id of vector.requirements) {
      assert(catalog.has(id), 'unknown requirement ' + id);
    }
  }
  checkReview(review, pin, [...ids]);
  return {requirements, vectors, specification: pin};
}

/** List regular files in portable relative path order, rejecting links and special entries. */
export function corpusFiles(directory) {
  const root = resolve(directory);
  assert(lstatSync(root).isDirectory(), 'expected a corpus directory');
  const files = [];
  // Reject links before descending. Recursive readdir can visit their targets eagerly.
  const pending = [''];
  while (pending.length) {
    const prefix = pending.pop();
    for (const entry of readdirSync(join(root, prefix), {withFileTypes: true})) {
      assert(!/[^a-zA-Z0-9._-]/.test(entry.name), 'invalid corpus path');
      const path = prefix + entry.name;
      if (entry.isDirectory()) {
        pending.push(path + '/');
      } else {
        assert(entry.isFile(), 'regular corpus files only');
        files.push(path);
      }
    }
  }
  return files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** Return exactly the bytes checked against the lock, including the separately hashed ledger. */
export function checkIntegrity(directory, lock) {
  assert.equal(lock.format, 'appium-corpus-v1');
  assert.match(lock.acceptanceCommit, /^[0-9a-f]{40}$/);
  const files = new Map();
  const manifest = createHash('sha256');
  for (const path of corpusFiles(directory)) {
    const bytes = readFileSync(join(directory, path));
    files.set(path, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (path === ledger) {
      assert.equal(digest, lock.ledgerSha256, 'review ledger digest mismatch');
    } else {
      manifest.update(digest + '  ' + path + '\n');
    }
  }
  assert(files.has(ledger), 'missing review ledger');
  assert.equal(manifest.digest('hex'), lock.corpusSha256, 'corpus digest mismatch');
  return files;
}

/** Check the lifecycle and decision chain without consulting Git. */
export function checkReview(review, pin, ids) {
  const {decisions, lifecycle, status} = review;
  assert.deepEqual(lifecycle, ['draft', 'independently-reviewed', 'accepted'], 'review lifecycle');
  assert(Array.isArray(decisions) && decisions.length < lifecycle.length, 'invalid decisions');
  assert.equal(status, lifecycle[decisions.length], 'review history length');
  assert.equal(review.specification, pin.url);
  assert.equal(review.sha256, pin.sha256);
  ids.sort();
  for (const [i, decision] of decisions.entries()) {
    const previous = decisions[i - 1];
    assert(typeof decision.id === 'string' && decision.id.length, 'missing decision ID');
    assert.equal(decision.corpusRevision, review.corpusRevision, 'decision revision');
    assert.equal(decision.specification, pin.url, 'decision specification');
    assert.equal(decision.sha256, pin.sha256, 'decision specification digest');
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

function reviewerId(reviewer) {
  if (typeof reviewer === 'string') {
    assert.match(reviewer, /^[^\s@]+@[^\s@]+$/);
    return reviewer.toLowerCase();
  }
  assert.deepEqual(Object.keys(reviewer), ['codexSessionId']);
  assert.match(reviewer.codexSessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  return reviewer.codexSessionId;
}
