import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../w3c/actions', import.meta.url));
const ledger = 'review/review-status.json';

/** List every regular file under the corpus root in portable manifest order. */
export function corpusFiles() {
  assert(lstatSync(root).isDirectory(), 'expected a corpus directory');
  const files = [];
  for (const entry of readdirSync(root, {recursive: true, withFileTypes: true})) {
    if (entry.isDirectory()) {
      continue;
    }
    assert(entry.isFile(), 'regular corpus files only');
    const path = relative(root, join(entry.parentPath, entry.name)).split(sep).join('/');
    assert(/^[a-zA-Z0-9._/-]+$/.test(path), 'invalid corpus path');
    files.push(path);
  }
  return files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** Verify the accepted export against a separately trusted lock before interpreting any JSON. */
export function checkIntegrity() {
  const lock = JSON.parse(readFileSync(new URL('../w3c/actions.lock.json', import.meta.url), 'utf8'));
  assert.equal(lock.format, 'appium-corpus-v1');
  assert.match(lock.acceptanceCommit, /^[0-9a-f]{40}$/);
  const files = corpusFiles();
  assert(files.includes(ledger), 'missing review ledger');
  const manifest = createHash('sha256');
  for (const path of files) {
    const hash = createHash('sha256')
      .update(readFileSync(join(root, path)))
      .digest('hex');
    if (path === ledger) {
      assert.equal(hash, lock.ledgerSha256, 'review ledger digest mismatch');
    } else {
      manifest.update(hash + '  ' + path + '\n');
    }
  }
  assert.equal(manifest.digest('hex'), lock.corpusSha256, 'corpus digest mismatch');
  return lock;
}
