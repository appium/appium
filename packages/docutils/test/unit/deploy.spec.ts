import assert from 'node:assert/strict';
import path from 'node:path';
import {before, beforeEach, describe, it, mock} from 'node:test';

import type * as DeployModule from '../../lib/builder/deploy.js';
import {DEFAULT_DEPLOY_ALIAS_TYPE, NAME_MKDOCS_YML} from '../../lib/constants.js';
import * as docutilsFs from '../../lib/fs.js';
import * as utils from '../../lib/utils/index.js';

const PYTHON_PATH = '/usr/local/bin/python3';
const MIKE_PATH = '/usr/local/bin/mike';
const PROJECT_DIR = path.resolve('/project');
const MKDOCS_YML_PATH = path.join(PROJECT_DIR, NAME_MKDOCS_YML);

/** The options that both `mike serve` and `mike deploy` have */
const COMMON_ARGS = ['--config-file', MKDOCS_YML_PATH, '--remote', 'origin', '--branch', 'gh-pages'];

/** The call signature of a function, without extra members such as the `cache` of a memoized one */
type Signature<T extends (...args: any[]) => any> = (...args: Parameters<T>) => ReturnType<T>;

describe('deploy', function () {
  const requirePython = mock.fn<typeof docutilsFs.requirePython>(async () => PYTHON_PATH);
  const isMkDocsInstalled = mock.fn<Signature<typeof docutilsFs.isMkDocsInstalled>>(async () => true);
  const findMkDocsYml = mock.fn<Signature<typeof docutilsFs.findMkDocsYml>>(async () => MKDOCS_YML_PATH);
  const findMike = mock.fn<typeof docutilsFs.findMike>(async () => MIKE_PATH);
  const execWithErrorHandling = mock.fn<typeof utils.execWithErrorHandling>(async () => ({
    stdout: '',
    stderr: '',
    code: 0,
  }));
  const spawnBackgroundProcess = mock.fn<typeof utils.spawnBackgroundProcess>(async () => undefined);

  let deploy: typeof DeployModule.deploy;

  before(async function () {
    mock.module('../../lib/fs.js', {
      namedExports: {...docutilsFs, requirePython, isMkDocsInstalled, findMkDocsYml, findMike},
    });
    mock.module('../../lib/utils/index.js', {
      namedExports: {...utils, execWithErrorHandling, spawnBackgroundProcess},
    });
    ({deploy} = await import('../../lib/builder/deploy.js'));
  });

  beforeEach(function () {
    execWithErrorHandling.mock.resetCalls();
    spawnBackgroundProcess.mock.resetCalls();
  });

  describe('serve', function () {
    /** Arguments of every `spawnBackgroundProcess` call */
    function serveCalls() {
      return spawnBackgroundProcess.mock.calls.map((call) => call.arguments);
    }

    for (const [opts, devAddr] of [
      [{}, 'localhost:8000'],
      [{port: 9000}, 'localhost:9000'],
      [{host: '0.0.0.0'}, '0.0.0.0:8000'],
      [{host: ''}, 'localhost:8000'],
      [{port: 9000, host: '0.0.0.0'}, '0.0.0.0:9000'],
    ] as const) {
      it(`should pass ${JSON.stringify(opts)} to mike serve as --dev-addr ${devAddr}`, async function () {
        await deploy({deployVersion: '1.0', serve: true, ...opts});

        assert.deepEqual(serveCalls(), [[MIKE_PATH, ['serve', ...COMMON_ARGS, '--dev-addr', devAddr], {}]]);
        assert.equal(execWithErrorHandling.mock.callCount(), 0);
      });
    }

    it('should not pass the options that only mike deploy has', async function () {
      await deploy({
        deployVersion: '1.0',
        serve: true,
        push: true,
        deployPrefix: 'docs',
        message: 'docs for %s',
        alias: 'latest',
      });

      assert.deepEqual(serveCalls(), [[MIKE_PATH, ['serve', ...COMMON_ARGS, '--dev-addr', 'localhost:8000'], {}]]);
    });
  });

  it('should pass the deployment options, but not the dev server address, to mike deploy', async function () {
    await deploy({
      deployVersion: '1.0',
      push: true,
      deployPrefix: 'docs',
      message: 'docs for %s',
      alias: 'latest',
      port: 9000,
      host: '0.0.0.0',
    });

    assert.equal(spawnBackgroundProcess.mock.callCount(), 0);
    assert.equal(execWithErrorHandling.mock.callCount(), 1);
    const [command, args = []] = execWithErrorHandling.mock.calls[0].arguments;
    assert.equal(command, MIKE_PATH);
    assert.equal(args[0], 'deploy');
    // the version and its alias are the last ones, the order of the options does not matter
    assert.deepEqual(args.slice(-2), ['1.0', 'latest']);
    assert.deepEqual(
      args.slice(1, -2).toSorted(),
      [
        ...COMMON_ARGS,
        '--push',
        '--deploy-prefix',
        'docs',
        '--message',
        'docs for 1.0',
        '--update-aliases',
        '--alias-type',
        DEFAULT_DEPLOY_ALIAS_TYPE,
      ].toSorted(),
    );
  });
});
