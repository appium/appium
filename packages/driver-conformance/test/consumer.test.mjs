import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';

import {fetchActions, loadActions} from '../scripts/consumer.mjs';
import {createWorkspace, git} from './fixture.mjs';

const temp = createWorkspace();
const source = new URL('../w3c/actions/', import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../w3c/actions.lock.json', import.meta.url), 'utf8'));

function fixture() {
  const directory = mkdtempSync(join(temp, 'export-'));
  cpSync(source, directory, {recursive: true});
  return directory;
}

test('read all accepted records with no repository or installed package', async () => {
  const dir = fixture();
  const helper = join(temp, 'standalone.mjs');
  cpSync(new URL('../scripts/consumer.mjs', import.meta.url), helper);
  const reader = await import(pathToFileURL(helper).href);
  const {vectors, requirements, specification} = reader.loadActions(dir, lock);
  assert.equal(requirements.length, 104);
  assert.equal(vectors.length, 177);
  assert.equal(specification.sha256, lock.specificationSha256);
  assert.equal(vectors.find(({id}) => id === 'T-V-001').steps[0].request.body, 7);
  assert.throws(() => reader.loadActions(dir, {...lock, corpusRevision: 'other'}), /corpus revision/);
});

test('revalidate every cached file before parsing JSON', () => {
  const dir = fixture();
  const path = join(dir, 'expected/validation.json');
  loadActions(dir, lock);
  writeFileSync(path, '{');
  assert.throws(() => loadActions(dir, lock), /corpus digest mismatch/);
  writeFileSync(join(dir, 'review/review-status.json'), '{');
  assert.throws(() => loadActions(dir, lock), /ledger digest mismatch/);
});

test('reject linked directories and nonportable names', () => {
  const dir = fixture();
  const invalid = join(dir, process.platform === 'win32' ? 'bad name' : 'bad\n');
  mkdirSync(invalid);
  assert.throws(() => loadActions(dir, lock), /invalid corpus path/);
  rmSync(invalid, {recursive: true});
  symlinkSync(dir, join(dir, 'loop'), 'junction');
  assert.throws(() => loadActions(dir, lock), /regular corpus files only/);
  rmSync(join(dir, 'loop'));
  renameSync(join(dir, 'expected'), join(temp, 'external'));
  symlinkSync(join(temp, 'external'), join(dir, 'expected'), 'junction');
  assert.throws(() => loadActions(dir, lock), /regular corpus files only/);
});

test('check acceptance semantics independently of file integrity', () => {
  const dir = fixture();
  const path = join(dir, 'review/review-status.json');
  const review = JSON.parse(readFileSync(path));
  for (const [edit, expected] of [
    [(r) => (r.status = 'draft'), /accepted corpus required/],
    [(r) => (r.decisions[0].corpusRevision = 'other'), /decision revision/],
    [(r) => (r.decisions[0].sha256 = 'other'), /decision specification digest/],
    [(r) => (r.decisions[0].reviewer = r.decisions[1].reviewer), /separate acceptor/],
    [(r) => (r.decisions[1].previous = null), /previous decision/],
    [(r) => r.decisions[0].coveredIds.pop(), /decision coverage/],
  ]) {
    const copy = structuredClone(review);
    edit(copy);
    const bytes = JSON.stringify(copy);
    writeFileSync(path, bytes);
    const ledgerSha256 = createHash('sha256').update(bytes).digest('hex');
    assert.throws(() => loadActions(dir, {...lock, ledgerSha256}), expected);
  }
});

test('fetch a pinned tree, protect existing data and clean up failed exports', (t) => {
  const repo = join(temp, 'source');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  cpSync(source, join(repo, 'packages/driver-conformance/w3c/actions'), {recursive: true});
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'fixture');
  const commit = git(repo, 'rev-parse', 'HEAD');
  const output = join(temp, 'retrieved');
  // Redirect the fixed remote to the local fixture. Disallow network protocols.
  const home = process.env.HOME;
  process.env.HOME = temp;
  t.after(() => {
    process.env.HOME = home;
  });
  writeFileSync(
    join(temp, '.gitconfig'),
    '[core]\n  autocrlf = true\n[protocol]\n  allow = never\n[protocol "file"]\n  allow = always\n[url "' +
      pathToFileURL(repo).href +
      '"]\n  insteadOf = https://github.com/appium/appium.git\n',
  );
  assert.throws(() => fetchActions('HEAD', output, lock), /full distribution commit/);
  assert.throws(() => fetchActions(commit, output, {...lock, ledgerSha256: 'wrong'}), /ledger digest mismatch/);
  assert.equal(fetchActions(commit, output, lock).vectors.length, 177);
  assert.throws(() => fetchActions(commit, output, lock), /EEXIST/);
  assert.equal(loadActions(output, lock).vectors.length, 177);
});

test('reject invalid records even when the fixture manifest matches', () => {
  const dir = fixture();
  const {vectors} = loadActions(dir, lock);
  const path = join(dir, 'expected/validation.json');
  const original = JSON.parse(readFileSync(path));
  const hashes = (paths) =>
    paths
      .map((name) => {
        const digest = createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest('hex');
        return digest + '  ' + name + '\n';
      })
      .join('');
  const paths = [
    'README.md',
    'expected/input-state.json',
    'expected/keyboard.json',
    'expected/mixed-input.json',
    'expected/modifiers.json',
    'expected/pointer.json',
    'expected/timing.json',
    'expected/validation.json',
    'expected/wheel.json',
    'keys.json',
    'requirements.json',
    'review/ambiguities.md',
    'review/coverage.md',
    'schema.json',
    'specification.json',
  ];
  const seal = () => ({...lock, corpusSha256: createHash('sha256').update(hashes(paths)).digest('hex')});
  assert.deepEqual(seal(), lock);
  const reject = (patch, error) => {
    writeFileSync(path, JSON.stringify([{...original[0], ...patch}, ...original.slice(1)]));
    assert.throws(() => loadActions(dir, seal()), error);
  };
  reject({status: 'draft'}, /unaccepted record/);
  reject({id: vectors[0].id}, /duplicate ID/);
  reject({requirements: ['R-missing']}, /unknown requirement/);
});
