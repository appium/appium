import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, before, beforeEach, describe, it, mock} from 'node:test';

import {fs as supportFs} from '@appium/support';
import * as teenProcess from 'teen_process';

import {NAME_BIN} from '../../lib/constants.js';
import {DocutilsError} from '../../lib/error.js';
import * as docutilsFs from '../../lib/fs.js';
import type * as ValidateModule from '../../lib/validate.js';

type ExecResult = {stdout: string; stderr: string; code: number | null};
type ExecImpl = (cmd: string, args: string[]) => Promise<ExecResult>;
/** A canned `exec` outcome: stdout text, a whole result, or an error to reject with */
type ExecOutcome = string | ExecResult | Error;

const PYTHON_FROM_PATH = '/usr/local/bin/python3';
const PYTHON_FROM_OPTS = '/opt/py/bin/python3';
const MKDOCS_YML_PATH = '/project/mkdocs.yml';
const WORK_DIR = '/work/site';
/** Python 2 (before 3.4) prints its version to stderr */
const PYTHON2_VERSION: ExecResult = {stdout: '', stderr: 'Python 2.7.18\n', code: 0};

const REQUIREMENTS_TXT = ['mkdocs==1.6.1', 'mkdocs-material==9.8.2', 'mike==2.2.0'].join('\n');
const INSTALLED_OK = [
  {name: 'mike', version: '2.2.0'},
  {name: 'mkdocs', version: '1.6.1'},
  {name: 'mkdocs-material', version: '9.8.2'},
  {name: 'pip', version: '24.0'},
];

/** What `python -m mkdocs --version` prints */
function mkdocsVersionOutput(version: string): string {
  return `python -m mkdocs, version ${version} from /usr/lib/python3.12/site-packages/mkdocs (Python 3.12)\n`;
}

/** How `teen_process` `exec` rejects when the command exits with a non-zero code */
function exitError(cmd: string, stderr: string): Error {
  return Object.assign(new Error(`Command '${cmd}' exited with code 1`), {stdout: '', stderr, code: 1});
}

/** Matches the hint to run `appium-docs init` */
const INIT_HINT = new RegExp(`${NAME_BIN} init`);

function respond(outcome: ExecOutcome): ExecResult {
  if (outcome instanceof Error) {
    throw outcome;
  }
  return typeof outcome === 'string' ? {stdout: outcome, stderr: '', code: 0} : outcome;
}

describe('DocutilsValidator', function () {
  const exec = mock.fn<ExecImpl>();
  const findPython = mock.fn<() => Promise<string | null>>();
  const isMkDocsInstalled = mock.fn<() => Promise<boolean>>();
  const findMkDocsYml = mock.fn<(cwd?: string) => Promise<string | undefined>>();
  const readMkDocsYml = mock.fn<(filepath: string) => Promise<Record<string, unknown>>>();

  let DocutilsValidator: typeof ValidateModule.DocutilsValidator;
  let requirementsTxt: string | Error;
  let requirementsReads: number;
  let pythonVersion: ExecOutcome;
  let pipList: ExecOutcome;
  let mkdocsVersion: ExecOutcome;

  before(async function () {
    mock.module('teen_process', {namedExports: {...teenProcess, exec}});
    mock.module('../../lib/fs.js', {
      namedExports: {...docutilsFs, findPython, isMkDocsInstalled, findMkDocsYml, readMkDocsYml},
    });
    ({DocutilsValidator} = await import('../../lib/validate.js'));
  });

  beforeEach(function () {
    requirementsTxt = REQUIREMENTS_TXT;
    requirementsReads = 0;
    pythonVersion = 'Python 3.12.1\n';
    pipList = JSON.stringify(INSTALLED_OK);
    mkdocsVersion = mkdocsVersionOutput('1.6.1');

    const realReadFile = supportFs.readFile;
    mock.method(supportFs, 'readFile', async (filepath: string, ...rest: unknown[]) => {
      if (path.basename(filepath) !== 'requirements.txt') {
        return await (realReadFile as (...args: unknown[]) => Promise<unknown>)(filepath, ...rest);
      }
      requirementsReads++;
      if (requirementsTxt instanceof Error) {
        throw requirementsTxt;
      }
      return requirementsTxt;
    });

    for (const fn of [exec, findPython, isMkDocsInstalled, findMkDocsYml, readMkDocsYml]) {
      fn.mock.resetCalls();
    }
    exec.mock.mockImplementation(async (_cmd, args) => {
      switch (args.join(' ')) {
        case '--version':
          return respond(pythonVersion);
        case '-m pip list --format json':
          return respond(pipList);
        case '-m mkdocs --version':
          return respond(mkdocsVersion);
        default:
          throw new Error(`unexpected exec args: ${args.join(' ')}`);
      }
    });
    findPython.mock.mockImplementation(async () => PYTHON_FROM_PATH);
    isMkDocsInstalled.mock.mockImplementation(async () => true);
    findMkDocsYml.mock.mockImplementation(async () => MKDOCS_YML_PATH);
    readMkDocsYml.mock.mockImplementation(async () => ({site_name: 'My Docs'}));
  });

  afterEach(function () {
    mock.restoreAll();
  });

  /** Runs one validation and collects every event it emits */
  async function run(validator: ValidateModule.DocutilsValidator) {
    const events = {
      begin: [] as unknown[],
      end: [] as number[],
      failures: [] as DocutilsError[],
      successes: [] as string[],
    };
    const onBegin = (kinds: unknown) => events.begin.push(kinds);
    const onEnd = (count: number) => events.end.push(count);
    const onFail = (err: DocutilsError) => events.failures.push(err);
    const onOk = (msg: string) => events.successes.push(msg);
    validator
      .on(DocutilsValidator.BEGIN, onBegin)
      .on(DocutilsValidator.END, onEnd)
      .on(DocutilsValidator.FAILURE, onFail)
      .on(DocutilsValidator.SUCCESS, onOk);
    try {
      await validator.validate();
    } finally {
      validator
        .off(DocutilsValidator.BEGIN, onBegin)
        .off(DocutilsValidator.END, onEnd)
        .off(DocutilsValidator.FAILURE, onFail)
        .off(DocutilsValidator.SUCCESS, onOk);
    }
    return events;
  }

  function failureMessages(events: {failures: DocutilsError[]}): string[] {
    return events.failures.map((err) => err.message);
  }

  /** Whether a success event matching `pattern` was emitted */
  function passed(events: {successes: string[]}, pattern: RegExp): boolean {
    return events.successes.some((msg) => pattern.test(msg));
  }

  function execArgs(): string[][] {
    return exec.mock.calls.map((call) => [call.arguments[0], ...call.arguments[1]]);
  }

  describe('validate()', function () {
    it('should run the Python and MkDocs checks in order and report no errors when all pass', async function () {
      const events = await run(new DocutilsValidator({python: true, mkdocs: true}));

      assert.deepStrictEqual(events.begin, [['python', 'mkdocs']]);
      assert.deepStrictEqual(events.failures, []);
      assert.deepStrictEqual(events.end, [0]);
      assert.deepStrictEqual(execArgs(), [
        [PYTHON_FROM_PATH, '--version'],
        [PYTHON_FROM_PATH, '-m', 'pip', 'list', '--format', 'json'],
        [PYTHON_FROM_PATH, '-m', 'mkdocs', '--version'],
      ]);
      assert.ok(passed(events, /Python version/));
      assert.ok(passed(events, /Python dependencies/));
      assert.ok(passed(events, /MkDocs install/));
      assert.ok(passed(events, /MkDocs config/));
    });

    it('should run only the Python checks when only python is requested', async function () {
      const events = await run(new DocutilsValidator({python: true}));

      assert.deepStrictEqual(events.begin, [['python']]);
      assert.deepStrictEqual(events.end, [0]);
      assert.deepStrictEqual(execArgs(), [
        [PYTHON_FROM_PATH, '--version'],
        [PYTHON_FROM_PATH, '-m', 'pip', 'list', '--format', 'json'],
      ]);
      assert.strictEqual(isMkDocsInstalled.mock.callCount(), 0);
      assert.strictEqual(findMkDocsYml.mock.callCount(), 0);
      assert.strictEqual(readMkDocsYml.mock.callCount(), 0);
    });

    it('should run only the MkDocs checks when only mkdocs is requested', async function () {
      const events = await run(new DocutilsValidator({mkdocs: true}));

      assert.deepStrictEqual(events.begin, [['mkdocs']]);
      assert.deepStrictEqual(events.end, [0]);
      assert.deepStrictEqual(execArgs(), [[PYTHON_FROM_PATH, '-m', 'mkdocs', '--version']]);
      assert.strictEqual(readMkDocsYml.mock.callCount(), 1);
    });

    it('should run no checks when no validation kind is requested', async function () {
      const events = await run(new DocutilsValidator({}));

      assert.deepStrictEqual(events.begin, [[]]);
      assert.deepStrictEqual(events.end, [0]);
      assert.strictEqual(exec.mock.callCount(), 0);
      assert.strictEqual(findPython.mock.callCount(), 0);
    });

    it('should emit a repeated failure once and count it once', async function () {
      findPython.mock.mockImplementation(async () => null);

      const events = await run(new DocutilsValidator({python: true, mkdocs: true}));

      // the Python version, Python deps and MkDocs checks all fail on the missing Python
      assert.strictEqual(events.failures.length, 1);
      assert.ok(events.failures[0] instanceof DocutilsError);
      assert.match(events.failures[0].message, /Could not find Python/);
      assert.strictEqual(exec.mock.callCount(), 0);
      // the config check does not need Python and still passes
      assert.strictEqual(events.successes.length, 1);
      assert.ok(passed(events, /MkDocs config/));
      assert.deepStrictEqual(events.end, [1]);
    });

    it('should count each distinct failure', async function () {
      pythonVersion = PYTHON2_VERSION;
      readMkDocsYml.mock.mockImplementation(async () => ({}));

      const events = await run(new DocutilsValidator({python: true, mkdocs: true}));

      assert.strictEqual(events.failures.length, 2);
      assert.deepStrictEqual(events.end, [2]);
    });

    it('should forget the failures of a previous run', async function () {
      pythonVersion = PYTHON2_VERSION;
      const validator = new DocutilsValidator({python: true});

      const first = await run(validator);
      const second = await run(validator);

      assert.strictEqual(first.failures.length, 1);
      assert.strictEqual(second.failures.length, 1);
      assert.deepStrictEqual(second.end, [1]);
    });

    it('should forget the failures of a previous run that was aborted', async function () {
      pythonVersion = PYTHON2_VERSION;
      requirementsTxt = 'mike==2.2.0';
      pipList = JSON.stringify([{name: 'mike', version: '2.2.0'}]);
      const validator = new DocutilsValidator({python: true, mkdocs: true});
      const failures: string[] = [];
      validator.on(DocutilsValidator.FAILURE, (err: DocutilsError) => failures.push(err.message));

      await assert.rejects(validator.validate(), DocutilsError);
      await assert.rejects(validator.validate(), DocutilsError);

      assert.strictEqual(failures.length, 2);
      assert.match(failures[0], /Python 3\.x/);
      assert.strictEqual(failures[1], failures[0]);
    });

    it('should read requirements.txt once per validator', async function () {
      const validator = new DocutilsValidator({python: true, mkdocs: true});

      await run(validator);
      await run(validator);

      assert.strictEqual(requirementsReads, 1);
    });
  });

  describe('Python version check', function () {
    it('should use the given Python path instead of looking one up', async function () {
      const events = await run(new DocutilsValidator({python: true, pythonPath: PYTHON_FROM_OPTS}));

      assert.strictEqual(findPython.mock.callCount(), 0);
      assert.deepStrictEqual(execArgs()[0], [PYTHON_FROM_OPTS, '--version']);
      assert.ok(passed(events, /Python version/));
    });

    it('should fail when the Python found is not Python 3', async function () {
      pythonVersion = PYTHON2_VERSION;

      const events = await run(new DocutilsValidator({python: true}));

      assert.strictEqual(events.failures.length, 1);
      assert.match(events.failures[0].message, /Python 3\.x/);
      assert.ok(!passed(events, /Python version/));
    });

    it('should fail when the Python version cannot be retrieved', async function () {
      pythonVersion = new Error('spawn python3 EACCES');

      const events = await run(new DocutilsValidator({python: true}));

      assert.strictEqual(events.failures.length, 1);
      assert.match(events.failures[0].message, /Could not retrieve Python version/);
      assert.ok(!passed(events, /Python version/));
      assert.ok(passed(events, /Python dependencies/));
    });
  });

  describe('Python dependencies check', function () {
    it('should list the missing and the mismatched packages but not the installed ones', async function () {
      pipList = JSON.stringify([
        {name: 'mkdocs', version: '1.6.1'},
        {name: 'mkdocs-material', version: '9.7.0'},
      ]);

      const events = await run(new DocutilsValidator({python: true}));

      assert.strictEqual(events.failures.length, 1);
      const [message] = failureMessages(events);
      assert.match(message, /^- mike @ 2\.2\.0$/m);
      assert.match(message, /^- mkdocs-material @ 9\.8\.2 \(found 9\.7\.0\)$/m);
      assert.doesNotMatch(message, /^- mkdocs @/m);
      assert.ok(!passed(events, /Python dependencies/));
    });

    it('should fail when only a package version differs', async function () {
      pipList = JSON.stringify(INSTALLED_OK.map((pkg) => (pkg.name === 'mike' ? {...pkg, version: '2.1.3'} : pkg)));

      const events = await run(new DocutilsValidator({python: true}));

      const [message] = failureMessages(events);
      assert.match(message, /^- mike @ 2\.2\.0 \(found 2\.1\.3\)$/m);
      assert.doesNotMatch(message, /could not be found/);
    });

    it('should fail when only a package is missing', async function () {
      pipList = JSON.stringify(INSTALLED_OK.filter((pkg) => pkg.name !== 'mike'));

      const events = await run(new DocutilsValidator({python: true}));

      const [message] = failureMessages(events);
      assert.match(message, /^- mike @ 2\.2\.0$/m);
      assert.doesNotMatch(message, /wrong version/);
    });

    it('should read requirements.txt with CRLF line endings and surrounding blanks', async function () {
      requirementsTxt = '\n  mkdocs==1.6.1  \r\n  mike==2.2.0\r\n\r\n';

      const events = await run(new DocutilsValidator({python: true}));

      assert.deepStrictEqual(events.failures, []);
      assert.ok(passed(events, /Python dependencies/));
    });

    it('should fail and name the Python path when pip cannot be run', async function () {
      pipList = exitError(`${PYTHON_FROM_OPTS} -m pip list --format json`, `${PYTHON_FROM_OPTS}: No module named pip`);

      const events = await run(new DocutilsValidator({python: true, pythonPath: PYTHON_FROM_OPTS}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(PYTHON_FROM_OPTS), message);
      assert.match(message, /pip/);
    });

    it('should fail and show the pip output when it is not JSON', async function () {
      const columns = 'Package    Version\n---------- -------\nmkdocs     1.6.1\n';
      pipList = columns;

      const events = await run(new DocutilsValidator({python: true}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(columns), message);
    });

    it('should abort the validation when requirements.txt cannot be read', async function () {
      const cause = Object.assign(new Error('ENOENT: no such file or directory'), {code: 'ENOENT'});
      requirementsTxt = cause;

      await assert.rejects(run(new DocutilsValidator({python: true})), (err: DocutilsError) => {
        assert.ok(err instanceof DocutilsError);
        assert.match(err.message, /requirements\.txt/);
        assert.strictEqual(err.cause, cause);
        return true;
      });
    });
  });

  describe('MkDocs check', function () {
    it('should fail with a hint to run init when MkDocs is not installed', async function () {
      isMkDocsInstalled.mock.mockImplementation(async () => false);

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.match(message, INIT_HINT);
      assert.ok(!execArgs().some((args) => args.includes('mkdocs')));
      assert.ok(!passed(events, /MkDocs install/));
    });

    it('should fail without running MkDocs when Python is not found', async function () {
      findPython.mock.mockImplementation(async () => null);

      const events = await run(new DocutilsValidator({mkdocs: true}));

      assert.strictEqual(events.failures.length, 1);
      assert.match(events.failures[0].message, /Could not find Python/);
      assert.strictEqual(isMkDocsInstalled.mock.callCount(), 0);
      assert.strictEqual(exec.mock.callCount(), 0);
      assert.ok(!passed(events, /MkDocs install/));
    });

    it('should fail and keep the error message when the MkDocs version cannot be retrieved', async function () {
      mkdocsVersion = exitError(`${PYTHON_FROM_PATH} -m mkdocs --version`, 'No module named mkdocs.__main__');

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.match(message, /Failed to get MkDocs version/);
      assert.match(message, /-m mkdocs --version' exited with code 1/);
    });

    it('should fail and show the output when the MkDocs version cannot be parsed', async function () {
      const output = 'mkdocs: unknown\n';
      mkdocsVersion = output;

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(output), message);
    });

    it('should fail and name both versions when the wrong MkDocs version is installed', async function () {
      mkdocsVersion = mkdocsVersionOutput('1.5.3');

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.match(message, /v1\.5\.3/);
      assert.match(message, /v1\.6\.1/);
      assert.ok(!passed(events, /MkDocs install/));
    });

    it('should pass when the installed MkDocs version is the required one', async function () {
      const events = await run(new DocutilsValidator({mkdocs: true, pythonPath: PYTHON_FROM_OPTS}));

      assert.deepStrictEqual(execArgs(), [[PYTHON_FROM_OPTS, '-m', 'mkdocs', '--version']]);
      assert.ok(passed(events, /MkDocs install/));
    });

    it('should abort the validation when requirements.txt has no mkdocs entry', async function () {
      requirementsTxt = 'mike==2.2.0';

      await assert.rejects(run(new DocutilsValidator({mkdocs: true})), (err: DocutilsError) => {
        assert.ok(err instanceof DocutilsError);
        assert.match(err.message, /No mkdocs package/);
        return true;
      });
    });
  });

  describe('mkdocs.yml check', function () {
    it('should read the given mkdocs.yml without looking one up', async function () {
      const ymlPath = '/elsewhere/docs.yml';

      const events = await run(new DocutilsValidator({mkdocs: true, mkdocsYml: ymlPath}));

      assert.strictEqual(findMkDocsYml.mock.callCount(), 0);
      assert.deepStrictEqual(readMkDocsYml.mock.calls[0].arguments, [ymlPath]);
      assert.ok(events.successes.some((msg) => msg.includes(ymlPath)));
    });

    it('should look up mkdocs.yml from the given working directory', async function () {
      await run(new DocutilsValidator({mkdocs: true, cwd: WORK_DIR}));

      assert.deepStrictEqual(findMkDocsYml.mock.calls[0].arguments, [WORK_DIR]);
      assert.deepStrictEqual(readMkDocsYml.mock.calls[0].arguments, [MKDOCS_YML_PATH]);
    });

    it('should look up mkdocs.yml from the process working directory by default', async function () {
      await run(new DocutilsValidator({mkdocs: true}));

      assert.deepStrictEqual(findMkDocsYml.mock.calls[0].arguments, [process.cwd()]);
    });

    it('should fail with a hint to run init when no mkdocs.yml is found', async function () {
      findMkDocsYml.mock.mockImplementation(async () => undefined);

      const events = await run(new DocutilsValidator({mkdocs: true, cwd: WORK_DIR}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(WORK_DIR), message);
      assert.match(message, INIT_HINT);
      assert.strictEqual(readMkDocsYml.mock.callCount(), 0);
    });

    it('should fail with a hint for --mkdocs-yml when the file does not exist', async function () {
      readMkDocsYml.mock.mockImplementation(async () => {
        throw Object.assign(new Error('ENOENT: no such file or directory'), {code: 'ENOENT'});
      });

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(MKDOCS_YML_PATH), message);
      assert.match(message, /--mkdocs-yml/);
    });

    it('should fail and keep the error when mkdocs.yml cannot be parsed', async function () {
      readMkDocsYml.mock.mockImplementation(async () => {
        throw new Error('Nested mappings are not allowed in compact mappings at line 3');
      });

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.ok(message.includes(MKDOCS_YML_PATH), message);
      assert.match(message, /Nested mappings are not allowed/);
      assert.doesNotMatch(message, /--mkdocs-yml/);
    });

    it('should fail when mkdocs.yml has no site_name', async function () {
      readMkDocsYml.mock.mockImplementation(async () => ({site_name: ''}));

      const events = await run(new DocutilsValidator({mkdocs: true}));

      const [message] = failureMessages(events);
      assert.match(message, /site_name/);
      assert.ok(!passed(events, /MkDocs config/));
    });
  });
});
