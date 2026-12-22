import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it} from 'node:test';

import {argify, relative} from '../../lib/utils/index.js';

describe('argify', function () {
  it('should create args from params', function () {
    // deploy example
    const version = '2.0';
    const mikeOpts = {
      'config-file': '/path/to/yml',
      push: true,
      remote: 'origin',
      branch: 'gh-pages',
      'deploy-prefix': '2.0',
      message: 'docs: a thing',
      port: 8100,
      host: 'localhost',
    };
    const mikeArgs = [
      ...argify(
        Object.fromEntries(
          Object.entries(mikeOpts).filter(
            ([key, value]) => !['port', 'host'].includes(key) && (typeof value === 'number' || Boolean(value)),
          ),
        ),
      ),
      version,
    ];
    assert.deepStrictEqual(mikeArgs, [
      '--config-file',
      '/path/to/yml',
      '--push',
      '--remote',
      'origin',
      '--branch',
      'gh-pages',
      '--deploy-prefix',
      '2.0',
      '--message',
      'docs: a thing',
      '2.0',
    ]);
  });
});

describe('relative', function () {
  const cwd = path.resolve('work');

  for (const [description, segments, expected] of [
    ['prepend ./ to a path inside the directory', ['docs', 'site'], `.${path.sep}${path.join('docs', 'site')}`],
    ['prepend ./ to a path whose name starts with two dots', ['..site'], `.${path.sep}..site`],
    ['not prepend ./ to a path outside the directory', ['..', 'project', 'site'], path.join('..', 'project', 'site')],
    ['not prepend ./ to the parent directory', ['..'], '..'],
  ] as const) {
    it(`should ${description}`, function () {
      const to = path.join(cwd, ...segments);
      assert.strictEqual(relative(cwd, to), expected);
      assert.strictEqual(relative(cwd)(to), expected);
    });
  }

  it('should return an absolute path on another drive as is', {skip: path.sep === '/'}, function () {
    assert.strictEqual(relative('C:\\work', 'D:\\project\\site'), 'D:\\project\\site');
  });
});
