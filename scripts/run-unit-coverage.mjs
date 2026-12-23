#!/usr/bin/env node
// @ts-check
/* eslint-disable no-console */

/**
 * Runs the `test:unit` script of every package with the coverage support built into Node.js
 * and prints the totals per package. In GitHub Actions they are also added to the job summary.
 *
 * Node.js only reports the files that the tests load, so the table also shows how many of the
 * files in `lib` these are.
 */

import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const PACKAGES_ROOT = path.resolve(import.meta.dirname, '..', 'packages');
const TEST_COMMAND = 'node --test ';
// The script of a package without unit tests
const NO_TESTS = 'exit 0';
// The records of an LCOV report with the total and the covered number of lines, branches and functions
const METRICS = /** @type {const} */ ([
  ['LF', 'LH'],
  ['BRF', 'BRH'],
  ['FNF', 'FNH'],
]);

/**
 * @typedef {{name: string, dir: string, script: string}} Package
 * @typedef {{name: string, loaded: number, total: number, counts: number[][]}} Coverage
 */

/** @returns {Package[]} the packages that have unit tests */
function findPackages() {
  return readdirSync(PACKAGES_ROOT)
    .map((name) => path.join(PACKAGES_ROOT, name))
    .filter((dir) => existsSync(path.join(dir, 'package.json')))
    .map((dir) => {
      const {name, scripts} = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      return {name, dir, script: scripts?.['test:unit'] ?? NO_TESTS};
    })
    .filter(({script}) => script !== NO_TESTS);
}

/**
 * @param {Package} pkg
 * @param {string} reportPath
 * @returns {boolean} whether the tests passed
 */
function runTests({name, dir, script}, reportPath) {
  // With source maps Node.js applies the include patterns to both the compiled and the original path
  const command =
    `${TEST_COMMAND}--experimental-test-coverage ` +
    '"--test-coverage-include=lib/**" "--test-coverage-include=build/lib/**" ' +
    '--test-reporter=spec --test-reporter-destination=stdout ' +
    `--test-reporter=lcov "--test-reporter-destination=${reportPath}" ` +
    script.slice(TEST_COMMAND.length);
  console.log(`\n> ${name}`);
  const {status, error} = spawnSync(command, {cwd: dir, shell: true, stdio: 'inherit'});
  if (error) {
    throw error;
  }
  return status === 0;
}

/**
 * @param {Package} pkg
 * @param {string} reportPath
 * @returns {Coverage}
 */
function readCoverage({name, dir}, reportPath) {
  // The stubs that Node.js generates for mocked modules are listed as `build/lib/*.js`. They are skipped.
  const files = readFileSync(reportPath, 'utf8')
    .split('end_of_record')
    .filter((record) => /^SF:lib[\\/].+\.ts$/m.test(record));
  if (!files.length) {
    throw new Error(`The coverage report of ${name} has no files from its 'lib' folder`);
  }
  /** @type {(key: string) => number} */
  const sum = (key) =>
    files.reduce((acc, record) => acc + Number(record.match(new RegExp(`^${key}:(\\d+)$`, 'm'))?.[1] ?? 0), 0);
  return {
    name,
    loaded: files.length,
    total: readdirSync(path.join(dir, 'lib'), {recursive: true}).filter((file) => String(file).endsWith('.ts')).length,
    counts: METRICS.map((keys) => keys.map(sum)),
  };
}

/**
 * @param {Coverage[]} rows
 * @returns {string}
 */
function toMarkdown(rows) {
  return [
    '### Unit test coverage',
    '',
    '| Package | Loaded files | Lines | Branches | Functions |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...rows.map(({name, loaded, total, counts}) => {
      const percents = counts.map(([all, covered]) => (all ? `${((100 * covered) / all).toFixed(1)}%` : 'n/a'));
      return `| ${[name, `${loaded} of ${total}`, ...percents].join(' | ')} |`;
    }),
    '',
  ].join('\n');
}

const reportsRoot = mkdtempSync(path.join(tmpdir(), 'appium-coverage-'));
try {
  const packages = findPackages();
  const unsupported = packages.filter(({script}) => !script.startsWith(TEST_COMMAND)).map(({name}) => name);
  if (unsupported.length) {
    throw new Error(`The 'test:unit' script must start with '${TEST_COMMAND}' in ${unsupported.join(', ')}`);
  }

  /** @type {(pkg: Package) => string} */
  const toReportPath = ({dir}) => path.join(reportsRoot, `${path.basename(dir)}.info`);
  // One package at a time, because some tests are sensitive to the CPU load
  const failed = packages.filter((pkg) => !runTests(pkg, toReportPath(pkg))).map(({name}) => name);
  if (failed.length) {
    throw new Error(`Unit tests failed in ${failed.join(', ')}`);
  }

  const summary = toMarkdown(packages.map((pkg) => readCoverage(pkg, toReportPath(pkg))));
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
} finally {
  rmSync(reportsRoot, {recursive: true, force: true});
}
