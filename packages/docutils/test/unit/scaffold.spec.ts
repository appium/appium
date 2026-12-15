import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs, tempDir} from '@appium/support';
import type {JsonObject} from '@appium/types';
import * as YAML from 'yaml';

import {NAME_MKDOCS_YML, NAME_PACKAGE_JSON} from '../../lib/constants.js';
import {DocutilsError} from '../../lib/error.js';
import {stringifyYaml} from '../../lib/fs.js';
import {initMkDocs} from '../../lib/init.js';
import {createScaffoldTask, type ScaffoldTaskOptions} from '../../lib/scaffold.js';

describe('scaffold', function () {
  // package.json lookups are cached by directory, so every test gets a directory of its own
  let cwd: string;

  beforeEach(async function () {
    cwd = await tempDir.openDir();
    await fs.writeFile(
      path.join(cwd, NAME_PACKAGE_JSON),
      JSON.stringify({name: 'demo', version: '1.0.0', description: 'Demo docs'}),
      'utf8',
    );
  });

  afterEach(async function () {
    await fs.rimraf(cwd);
  });

  describe('createScaffoldTask()', function () {
    const initJson = createScaffoldTask<ScaffoldTaskOptions, JsonObject>(
      'config.json',
      {docs_dir: 'docs', nested: {site_dir: 'site'}},
      'JSON configuration',
    );
    const initYaml = createScaffoldTask<ScaffoldTaskOptions, JsonObject>(
      'config.yml',
      {docs_dir: 'docs', nested: {site_dir: 'site'}},
      'YAML configuration',
      {deserialize: YAML.parse, serialize: stringifyYaml},
    );

    it('should write a new file as indented JSON by default', async function () {
      const result = await initJson({cwd});
      assert.deepEqual(result, {
        path: path.join(cwd, 'config.json'),
        content: {docs_dir: 'docs', nested: {site_dir: 'site'}},
      });
      assert.equal(
        await fs.readFile(result.path, 'utf8'),
        '{\n  "docs_dir": "docs",\n  "nested": {\n    "site_dir": "site"\n  }\n}',
      );
    });

    it('should write a new file with the given serializer', async function () {
      const {path: dest} = await initYaml({cwd});
      assert.equal(await fs.readFile(dest, 'utf8'), 'docs_dir: docs\nnested:\n  site_dir: site\n');
    });

    it('should update an existing file with the given serializer if overwrite is set', async function () {
      const dest = path.join(cwd, 'config.yml');
      await fs.writeFile(dest, 'theme: material\n', 'utf8');
      await initYaml({cwd, overwrite: true});
      assert.equal(await fs.readFile(dest, 'utf8'), 'theme: material\ndocs_dir: docs\nnested:\n  site_dir: site\n');
    });

    // MkDocs reads the file with a YAML 1.1 parser, for which an unquoted `no` is a boolean
    it('should keep strings quoted which YAML 1.1 would read as another type', async function () {
      const dest = path.join(cwd, 'config.yml');
      await fs.writeFile(dest, 'language: "no"\n', 'utf8');
      await initYaml({cwd, overwrite: true});
      assert.equal(await fs.readFile(dest, 'utf8'), 'language: "no"\ndocs_dir: docs\nnested:\n  site_dir: site\n');
    });

    it('should leave an existing file alone if overwrite is not set', async function () {
      const dest = path.join(cwd, 'config.yml');
      await fs.writeFile(dest, 'theme: material\n', 'utf8');
      await initYaml({cwd});
      assert.equal(await fs.readFile(dest, 'utf8'), 'theme: material\n');
    });

    it('should not write anything in a dry run', async function () {
      const {path: dest, content} = await initYaml({cwd, dryRun: true});
      assert.deepEqual(content, {docs_dir: 'docs', nested: {site_dir: 'site'}});
      assert.equal(await fs.exists(dest), false);
    });

    it('should not replace an existing file which cannot be parsed', async function () {
      const dest = path.join(cwd, 'config.json');
      await fs.writeFile(dest, '{"docs_dir": ', 'utf8');
      await assert.rejects(initJson({cwd, overwrite: true}));
      assert.equal(await fs.readFile(dest, 'utf8'), '{"docs_dir": ');
    });

    it('should reject with a DocutilsError if the file cannot be written', async function () {
      const dest = path.join(cwd, 'missing', 'config.yml');
      await assert.rejects(initYaml({cwd, dest}), (err) => {
        assert.ok(err instanceof DocutilsError);
        assert.match(err.message, /^Could not write to .*config\.yml\. Reason: /);
        return true;
      });
    });

    it('should pass the task specific options and package.json to the transformer', async function () {
      const initTransformed = createScaffoldTask<ScaffoldTaskOptions & {suffix: string}, JsonObject>(
        'config.json',
        {docs_dir: 'docs'},
        'transformed configuration',
        {transform: (content, opts, pkg) => ({...content, site_name: `${pkg.name}${opts.suffix}`, opts: {...opts}})},
      );
      const {content} = await initTransformed({cwd, dryRun: true, suffix: '-docs'});
      assert.deepEqual(content, {docs_dir: 'docs', site_name: 'demo-docs', opts: {suffix: '-docs'}});
    });
  });

  describe('initMkDocs()', function () {
    it('should write mkdocs.yml as YAML', async function () {
      await initMkDocs({cwd});
      assert.equal(
        await fs.readFile(path.join(cwd, NAME_MKDOCS_YML), 'utf8'),
        [
          'INHERIT: ./node_modules/@appium/docutils/base-mkdocs.yml',
          'docs_dir: docs',
          'site_dir: site',
          'site_name: demo',
          'site_description: Demo docs',
          '',
        ].join('\n'),
      );
    });

    it('should keep the YAML 1.1 booleans and the strings of an existing mkdocs.yml', async function () {
      const dest = path.join(cwd, NAME_MKDOCS_YML);
      await fs.writeFile(
        dest,
        [
          'strict: yes',
          'use_directory_urls: no',
          'copyright: "no"',
          'markdown_extensions:',
          '  - pymdownx.snippets:',
          '      base_path: .',
          'nav:',
          '  - No: no.md',
          'extra:',
          '  answer: y',
          '',
        ].join('\n'),
        'utf8',
      );
      await initMkDocs({cwd, overwrite: true});
      assert.equal(
        await fs.readFile(dest, 'utf8'),
        [
          'strict: true',
          'use_directory_urls: false',
          'copyright: "no"',
          'markdown_extensions:',
          '  - pymdownx.snippets:',
          '      base_path: "."',
          'nav:',
          '  - "No": no.md',
          'extra:',
          '  answer: "y"',
          'INHERIT: ./node_modules/@appium/docutils/base-mkdocs.yml',
          'docs_dir: docs',
          'site_dir: site',
          'site_name: demo',
          'site_description: Demo docs',
          '',
        ].join('\n'),
      );
    });
  });
});
