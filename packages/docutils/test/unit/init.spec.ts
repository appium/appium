import assert from 'node:assert/strict';
import {after, before, beforeEach, describe, it, mock} from 'node:test';

import * as teenProcess from 'teen_process';

import {PIP_ENV_VARS} from '../../lib/constants.js';
import type * as InitModule from '../../lib/init.js';

type ExecResult = {stdout: string; stderr: string; code: number | null};
type ExecImpl = (cmd: string, args: string[], opts?: {env?: NodeJS.ProcessEnv; shell?: boolean}) => Promise<ExecResult>;

const PYTHON_PATH = '/opt/py/bin/python3';
const PROXY_VAR = 'APPIUM_DOCUTILS_TEST_PROXY';

describe('initPython', function () {
  const exec = mock.fn<ExecImpl>();
  let initPython: typeof InitModule.initPython;

  before(async function () {
    mock.module('teen_process', {namedExports: {...teenProcess, exec}});
    ({initPython} = await import('../../lib/init.js'));
    process.env[PROXY_VAR] = 'http://proxy.example:3128';
  });

  after(function () {
    delete process.env[PROXY_VAR];
  });

  beforeEach(function () {
    exec.mock.resetCalls();
    exec.mock.mockImplementation(async () => ({stdout: '', stderr: '', code: 0}));
  });

  it('should run pip with the pip variables added to the current environment', async function () {
    await initPython({pythonPath: PYTHON_PATH});

    assert.strictEqual(exec.mock.callCount(), 1);
    const [cmd, args, opts] = exec.mock.calls[0].arguments;
    assert.strictEqual(cmd, PYTHON_PATH);
    assert.deepStrictEqual(args.slice(0, 3), ['-m', 'pip', 'install']);
    assert.strictEqual(opts?.env?.[PROXY_VAR], 'http://proxy.example:3128');
    for (const [name, value] of Object.entries(PIP_ENV_VARS)) {
      assert.strictEqual(opts?.env?.[name], value);
    }
  });

  it('runs the interpreter directly when its path contains spaces', async function () {
    const pythonPath = 'C:\\Users\\Jane Doe\\venv\\Scripts\\python.exe';
    await initPython({pythonPath});

    const [cmd, args, opts] = exec.mock.calls[0].arguments;
    assert.strictEqual(cmd, pythonPath);
    assert.ok(!opts?.shell);
    assert.deepStrictEqual(args.slice(0, 4), ['-m', 'pip', 'install', '-r']);
  });

  it('should not run pip in dry-run mode', async function () {
    await initPython({pythonPath: PYTHON_PATH, dryRun: true});

    assert.strictEqual(exec.mock.callCount(), 0);
  });
});
