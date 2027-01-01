import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {devNull, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {after} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
env.GIT_CONFIG_GLOBAL = devNull;
env.GIT_CONFIG_NOSYSTEM = '1';

/** Isolate fixture Git state and let extracted packages resolve the existing Ajv installation. */
export function createWorkspace() {
  const temp = mkdtempSync(join(tmpdir(), 'actions-corpus-'));
  after(() => rmSync(temp, {recursive: true, force: true}));
  const require = createRequire(import.meta.url);
  symlinkSync(dirname(dirname(require.resolve('ajv/package.json'))), join(temp, 'node_modules'), 'junction');
  return temp;
}

/** Copy only the validator and corpus files into a disposable directory. */
export function copyPackage(path) {
  for (const folder of ['w3c', 'scripts']) {
    cpSync(join(root, folder), join(path, folder), {recursive: true});
  }
  return path;
}

/** Run Git with a fixture author and no user configuration. */
export function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=author@example.invalid', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Exercise the same CLI that validates the installed package. */
export function runValidator(cwd, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, ['scripts/validate.mjs', ...args], {
    cwd,
    env: {...env, ...extraEnv},
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}
