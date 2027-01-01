import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

import {copyPackage, createWorkspace, git, runValidator} from './fixture.mjs';

const temp = createWorkspace();
const corpus = 'w3c/actions';
const ledger = corpus + '/review/review-status.json';
const lock = 'w3c/actions.lock.json';

function copy(name) {
  return copyPackage(join(temp, name));
}

function validate(cwd, args, status, message, extraEnv) {
  const result = runValidator(cwd, args, extraEnv);
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, output);
  assert.match(output, message);
  if (status !== 0 || !args.includes('--history')) {
    assert.doesNotMatch(output, /Git provenance verified/);
  }
}

function checkExport(cwd, available) {
  validate(cwd, [], 0, /Content integrity verified[\s\S]*Git provenance not checked/);
  if (available) {
    validate(cwd, ['--history'], 0, /Git provenance verified/);
  } else {
    validate(cwd, ['--history'], 2, /Git provenance unavailable/);
  }
}

test('standalone accepted export without Git', () => {
  const dir = copy('standalone');
  checkExport(dir, false);
  validate(dir, ['--candidate', '--history'], 1, /either candidate validation or historical verification/);
});

test('reject repeated sources before opening either path', () => {
  const dir = copy('sources');
  const missing = '--source=missing';
  const wrong = '--source=' + lock;
  for (const args of [
    [missing, missing],
    [missing, wrong],
    [wrong, missing],
  ]) {
    validate(dir, args, 1, /duplicate --source/);
  }
  validate(dir, [wrong], 1, /Unexpected source digest/);
});

test('reject a linked directory even when its contents are identical', () => {
  const dir = copy('linked');
  const path = join(dir, corpus, 'expected');
  renameSync(path, join(dir, 'outside'));
  symlinkSync(join(dir, 'outside'), path, 'junction');
  validate(dir, [], 1, /regular corpus files only/);
});

for (const [name, modify] of [
  [
    'modified expectation',
    (dir) => {
      const file = join(dir, 'expected/keyboard.json');
      const vectors = JSON.parse(readFileSync(file, 'utf8'));
      vectors[0].steps[0].events = {kind: 'empty'};
      writeFileSync(file, JSON.stringify(vectors, null, 2) + '\n');
    },
  ],
  ['extra file', (dir) => writeFileSync(join(dir, 'review/extra'), '')],
  ['removed file', (dir) => rmSync(join(dir, 'keys.json'))],
  ['renamed file', (dir) => renameSync(join(dir, 'keys.json'), join(dir, 'keyboard.json'))],
  [
    'modified specification pin',
    (dir) => {
      const file = join(dir, 'specification.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace('20261223', '20261224'));
    },
  ],
  ['changed generated documentation', (dir) => writeFileSync(join(dir, 'review/coverage.md'), '')],
  [
    'record status rollback',
    (dir) => {
      const file = join(dir, 'requirements.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace('"accepted"', '"draft"'));
    },
  ],
]) {
  test('reject ' + name, () => {
    const dir = copy(name);
    modify(join(dir, corpus));
    validate(dir, [], 1, /corpus digest mismatch/);
  });
}

test('a missing lock or ledger cannot fall back to draft validation', () => {
  for (const path of [lock, ledger]) {
    const dir = copy('missing-' + path.split('/').pop());
    rmSync(join(dir, path));
    validate(dir, [], 1, /ENOENT|missing review ledger/);
  }
});

test('check both the ledger digest and transition semantics without history', () => {
  const dir = copy('decisions');
  const review = JSON.parse(readFileSync(join(dir, ledger), 'utf8'));
  review.decisions[1].reason += ' Edited.';
  writeFileSync(join(dir, ledger), JSON.stringify(review));
  validate(dir, [], 1, /review ledger digest mismatch/);
  review.decisions[1].from = 'draft';
  writeFileSync(join(dir, ledger), JSON.stringify(review));
  lockFixture(dir);
  validate(dir, [], 1, /decision source/);
});

function lockFixture(dir, acceptanceCommit) {
  const data = JSON.parse(readFileSync(join(dir, lock), 'utf8'));
  data.ledgerSha256 = createHash('sha256')
    .update(readFileSync(join(dir, ledger)))
    .digest('hex');
  if (acceptanceCommit) {
    data.acceptanceCommit = acceptanceCommit;
  }
  writeFileSync(join(dir, lock), JSON.stringify(data));
}

// Build original evidence locally so even a source archive can run the integration tests.
function makeHistory(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(dir, 'checkout', '-qb', 'feature');
  const review = JSON.parse(readFileSync(join(dir, ledger), 'utf8'));
  const actions = join(dir, corpus);
  const files = ['requirements.json', ...readdirSync(join(actions, 'expected')).map((f) => 'expected/' + f)];
  const accepted = files.map((file) => readFileSync(join(actions, file), 'utf8'));
  let commit;
  for (const [i, status] of review.lifecycle.entries()) {
    for (const [index, file] of files.entries()) {
      const text = accepted[index];
      writeFileSync(join(actions, file), text.replaceAll('"status": "accepted"', '"status": "' + status + '"'));
    }
    if (i) {
      Object.assign(review.decisions[i - 1], {
        id: 'test-' + i,
        previous: i === 1 ? null : 'test-1',
        reviewer: 'reviewer' + i + '@example.invalid',
        reviewedCommit: commit,
        reason: 'Synthetic fixture',
      });
    }
    writeFileSync(join(dir, ledger), JSON.stringify({...review, status, decisions: review.decisions.slice(0, i)}));
    git(dir, 'add', corpus);
    git(dir, 'commit', '-qm', status);
    commit = git(dir, 'rev-parse', 'HEAD');
  }
  lockFixture(dir, commit);
  git(dir, 'add', lock, 'scripts');
  git(dir, 'commit', '-qm', 'portable identity');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'diverged upstream');
  git(dir, 'checkout', '-q', 'feature');
}

test('only raw first parents count for recorded decisions', () => {
  const dir = copy('parents');
  makeHistory(dir);
  const accepted = git(dir, 'rev-parse', 'HEAD~1');
  const reviewed = git(dir, 'rev-parse', 'HEAD~2');
  const draft = git(dir, 'rev-parse', 'HEAD~3');
  const wrong = git(dir, 'commit-tree', accepted + '^{tree}', '-p', draft, '-m', 'wrong parent');
  lockFixture(dir, wrong);
  validate(dir, ['--history'], 1, /wrong reviewed commit/);
  const grafts = join(dir, '.git/info/grafts');
  writeFileSync(grafts, wrong + ' ' + reviewed + '\n');
  validate(dir, ['--history'], 1, /wrong reviewed commit/);
  lockFixture(dir, accepted);
  writeFileSync(grafts, accepted + ' ' + draft + '\n');
  validate(dir, ['--history'], 0, /Git provenance verified/);
  validate(dir, ['--candidate'], 0, /Authoring candidate only/);
  const candidate = git(dir, 'commit-tree', 'HEAD^{tree}', '-p', wrong, '-m', 'candidate');
  git(dir, 'checkout', '-q', '--detach', candidate);
  writeFileSync(grafts, wrong + ' ' + reviewed + '\n');
  validate(dir, ['--candidate'], 1, /wrong reviewed commit/);
});

test('distinguish contradictory objects and paths from unavailable evidence', () => {
  const dir = copy('objects');
  makeHistory(dir);
  git(dir, 'tag', '-a', 'acceptance', 'HEAD~1', '-m', 'tag');
  for (const ref of ['acceptance', 'HEAD~1^{tree}', 'HEAD~1:' + ledger]) {
    lockFixture(dir, git(dir, 'rev-parse', ref));
    validate(dir, ['--history'], 1, /expected commit object/);
  }
  lockFixture(dir, git(dir, 'rev-parse', 'HEAD~4'));
  validate(dir, ['--history'], 1, /missing review ledger/);
  lockFixture(dir, git(dir, 'rev-parse', 'HEAD~3'));
  validate(dir, ['--history'], 1, /missing acceptance decision/);
  lockFixture(dir, '0'.repeat(40));
  validate(dir, ['--history'], 2, /Git provenance unavailable/);
});

test('historical corpus entries must be regular files', async (t) => {
  const dir = copy('modes');
  makeHistory(dir);
  const path = corpus + '/keys.json';
  const blob = git(dir, 'rev-parse', 'HEAD~1:' + path);
  const commit = git(dir, 'rev-parse', 'HEAD~1');
  for (const [name, mode, object] of [
    ['executable', '100755', blob],
    ['same-blob symlink', '120000', blob],
    ['gitlink', '160000', commit],
    ['dangling gitlink', '160000', 'a'.repeat(40)],
  ]) {
    await t.test(name, () => {
      git(dir, 'update-index', '--cacheinfo', mode, object, path);
      const tree = git(dir, 'write-tree');
      lockFixture(dir, git(dir, 'commit-tree', tree, '-p', 'HEAD~2', '-m', name));
      if (mode === '100755') {
        validate(dir, ['--history'], 0, /Git provenance verified/);
      } else {
        validate(dir, ['--history'], 1, /regular corpus file.*keys\.json/);
      }
    });
  }
});

test('distinguish a missing file from an unreadable blob', () => {
  const dir = copy('paths');
  makeHistory(dir);
  const accepted = git(dir, 'rev-parse', 'HEAD~1');
  const path = corpus + '/keys.json';
  git(dir, 'rm', '--cached', '-q', path);
  const tree = git(dir, 'write-tree');
  lockFixture(dir, git(dir, 'commit-tree', tree, '-p', 'HEAD~2', '-m', 'missing keys'));
  validate(dir, ['--history'], 1, /corpus files/);
  lockFixture(dir, accepted);
  const blob = git(dir, 'rev-parse', accepted + ':' + path);
  rmSync(join(dir, '.git/objects', blob.slice(0, 2), blob.slice(2)));
  validate(dir, ['--history'], 2, /Git provenance unavailable/);
});

test('original history and integration topologies', async (t) => {
  const dir = copy('history');
  makeHistory(dir);
  await t.test('original branch', () => checkExport(dir, true));
  await t.test('contradictory history fails instead of reporting unavailable', () => {
    const path = join(dir, lock);
    const data = readFileSync(path);
    lockFixture(dir, git(dir, 'rev-parse', 'HEAD'));
    validate(dir, ['--history'], 1, /wrong reviewed commit/);
    writeFileSync(path, data);
  });
  await t.test('a replacement ledger and lock cannot rewrite the original decision', () => {
    const target = join(temp, 'replacement');
    git(temp, 'clone', '-q', dir, target);
    const review = JSON.parse(readFileSync(join(target, ledger), 'utf8'));
    review.decisions[1].reason += ' Replacement.';
    writeFileSync(join(target, ledger), JSON.stringify(review));
    lockFixture(target);
    validate(target, ['--history'], 1, /accepted snapshot/);
  });
  for (const kind of ['LF', 'CRLF', 'alternate']) {
    await t.test('respect ' + kind + ' shallow boundary with local parent objects', () => {
      const target = join(temp, 'boundary-' + kind);
      git(temp, 'clone', '-q', dir, target);
      const alternate = kind === 'alternate';
      const path = join(target, alternate ? 'other-shallow' : '.git/shallow');
      const env = alternate ? {GIT_SHALLOW_FILE: path} : {};
      writeFileSync(path, git(target, 'rev-parse', 'HEAD~2') + (kind === 'CRLF' ? '\r\n' : '\n'));
      validate(target, [], 0, /Git provenance not checked/, env);
      validate(target, ['--history'], 2, /Git provenance unavailable/, env);
      validate(target, ['--candidate'], 1, /GitUnavailable/, env);
    });
  }
  for (const depth of [2, 3, 4]) {
    await t.test('shallow history at depth ' + depth, () => {
      const target = join(temp, 'depth-' + depth);
      git(temp, 'clone', '-q', '--no-local', '--depth=' + depth, dir, target);
      checkExport(target, depth === 4);
    });
  }
  for (const kind of ['merge', 'squash', 'rebase', 'shallow']) {
    await t.test(kind, () => {
      git(dir, 'checkout', '-qb', kind, kind === 'rebase' || kind === 'shallow' ? 'feature' : 'main');
      if (kind === 'merge') {
        git(dir, 'merge', '--no-ff', '--no-edit', 'feature');
      } else if (kind === 'squash') {
        git(dir, 'merge', '--squash', 'feature');
        git(dir, 'commit', '-qm', 'squash');
      } else if (kind === 'rebase') {
        git(dir, 'rebase', 'main');
      }
      // Exclude unreachable original objects after squash or rebase.
      const target = join(temp, kind);
      const depth = kind === 'shallow' ? ['--depth=1'] : [];
      git(temp, 'clone', '-q', '--no-local', '--single-branch', ...depth, dir, target);
      checkExport(target, kind === 'merge');
    });
  }
});
