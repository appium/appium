import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import appiumOxfmtConfig, {
  createFormatOptions,
  defineConfig as defineOxfmtConfig,
  editorConfigFallbacks,
  hasEditorConfig,
  ignorePatterns as oxfmtIgnorePatterns,
  resolveEditorConfigFallbacks,
} from '../oxfmt.mjs';
import appiumOxlintConfig, {
  defineConfig as defineOxlintConfig,
  ignorePatterns as oxlintIgnorePatterns,
} from '../oxlint.mjs';

if (!appiumOxlintConfig?.overrides?.length) {
  throw new Error('invalid oxlint config');
}

if (!oxlintIgnorePatterns?.length) {
  throw new Error('invalid oxlint ignorePatterns');
}

if (typeof defineOxlintConfig !== 'function') {
  throw new Error('invalid oxlint defineConfig');
}

if (!appiumOxfmtConfig?.singleQuote) {
  throw new Error('invalid oxfmt config');
}

if (!oxfmtIgnorePatterns?.length) {
  throw new Error('invalid oxfmt ignorePatterns');
}

if (typeof defineOxfmtConfig !== 'function') {
  throw new Error('invalid oxfmt defineConfig');
}

if (editorConfigFallbacks.printWidth !== 120 || editorConfigFallbacks.endOfLine !== 'lf') {
  throw new Error('invalid editorConfigFallbacks');
}

const optionsWithoutEditorConfig = createFormatOptions(path.join(os.tmpdir(), 'no-editorconfig-here'));
if (optionsWithoutEditorConfig.printWidth !== 120) {
  throw new Error('expected editorConfigFallbacks when .editorconfig is absent');
}

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const optionsWithEditorConfig = createFormatOptions(monorepoRoot);
if (optionsWithEditorConfig.printWidth !== undefined || optionsWithEditorConfig.tabWidth !== undefined) {
  throw new Error('expected fully defined .editorconfig options to stay unset');
}

if (!hasEditorConfig(monorepoRoot)) {
  throw new Error('expected monorepo root to have .editorconfig');
}

const partialEditorConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oxc-config-test-'));
try {
  fs.writeFileSync(path.join(partialEditorConfigDir, '.editorconfig'), `[*]\nindent_size = 2\n`);

  const partialFallbacks = resolveEditorConfigFallbacks(partialEditorConfigDir);
  if (partialFallbacks.tabWidth !== undefined) {
    throw new Error('tabWidth should come from .editorconfig when indent_size is set');
  }
  if (partialFallbacks.printWidth !== 120) {
    throw new Error('printWidth fallback expected when max_line_length is absent');
  }

  const partialOptions = createFormatOptions(partialEditorConfigDir);
  if (partialOptions.printWidth !== 120 || partialOptions.endOfLine !== 'lf') {
    throw new Error('expected per-option fallbacks for unset .editorconfig properties');
  }
} finally {
  fs.rmSync(partialEditorConfigDir, {recursive: true, force: true});
}

const lintDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oxlint-test-'));
try {
  const configUrl = new URL('../oxlint.mjs', import.meta.url);
  fs.writeFileSync(
    path.join(lintDir, 'oxlint.config.mjs'),
    `import config from '${configUrl}'; export default {extends: [config]};`,
  );
  const source = `function helper() {}
export class Example {
  #value = 1;
  read() { helper(); return this.#value; }
}`;
  const files = [
    'config.mjs',
    'lib/example.ts',
    'packages/example/lib/nested/example.tsx',
    'test/example.js',
    'view.jsx',
  ];
  for (const file of files) {
    const target = path.join(lintDir, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, source);
  }
  fs.writeFileSync(path.join(lintDir, 'example.cjs'), source.replace('export class', 'module.exports = class') + ';');
  fs.writeFileSync(
    path.join(lintDir, 'lib', 'ordered.ts'),
    'export function read() { helper(); } function helper() {}',
  );
  fs.writeFileSync(path.join(lintDir, 'logger.ts'), 'const log = () => 1; export default log;');
  fs.writeFileSync(path.join(lintDir, 'types.ts'), 'const key = "id"; export default interface Item { [key]: string }');
  fs.writeFileSync(
    path.join(lintDir, 'default.ts'),
    'function helper() {} export default function read() { helper(); }',
  );
  const cli = fileURLToPath(new URL('./bin/oxlint', import.meta.resolve('oxlint/package.json')));
  const output = execFileSync(process.execPath, [cli, '-c', 'oxlint.config.mjs', '-f', 'json', '.'], {
    cwd: lintDir,
    encoding: 'utf8',
  });
  const warnings = JSON.parse(output).diagnostics.filter(({code}) => code === 'appium(member-order)');
  assert.deepEqual(
    warnings
      .map(({filename, severity, labels}) => [filename.replaceAll(path.sep, '/'), severity, labels[0].span.line])
      .sort(),
    [
      ...files.flatMap((file) => [
        [file, 'warning', 1],
        [file, 'warning', 3],
      ]),
      ['example.cjs', 'warning', 3],
      ['default.ts', 'warning', 1],
    ].sort(),
  );
} finally {
  fs.rmSync(lintDir, {recursive: true, force: true});
}
