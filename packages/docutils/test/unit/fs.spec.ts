import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs, tempDir} from '@appium/support';

import {NAME_MKDOCS_YML} from '../../lib/constants.js';
import {readMkDocsYml, stringifyYaml} from '../../lib/fs.js';

describe('readMkDocsYml', function () {
  // Results are cached by path, so every test gets a directory of its own
  let root: string;

  beforeEach(async function () {
    root = await tempDir.openDir();
  });

  afterEach(async function () {
    await fs.rimraf(root);
  });

  async function writeYml(relPath: string, content: Record<string, string>): Promise<string> {
    const filepath = path.join(root, relPath);
    await fs.mkdirp(path.dirname(filepath));
    await fs.writeFile(filepath, stringifyYaml(content), 'utf8');
    return filepath;
  }

  it('should resolve site_dir against the directory of mkdocs.yml', async function () {
    const mkDocsYml = await writeYml(`project/${NAME_MKDOCS_YML}`, {site_dir: 'public'});

    assert.equal((await readMkDocsYml(mkDocsYml)).site_dir, path.join(root, 'project', 'public'));
  });

  it('should resolve inherited dirs against the directory of mkdocs.yml, not of the inherited file', async function () {
    await writeYml('shared/base.yml', {site_dir: 'public', docs_dir: 'pages'});
    const mkDocsYml = await writeYml(`project/${NAME_MKDOCS_YML}`, {INHERIT: '../shared/base.yml'});

    const {site_dir: siteDir, docs_dir: docsDir} = await readMkDocsYml(mkDocsYml);
    assert.equal(siteDir, path.join(root, 'project', 'public'));
    assert.equal(docsDir, path.join(root, 'project', 'pages'));
  });

  it('should find an inherited file relative to the file that names it', async function () {
    await writeYml('shared/common/root.yml', {site_dir: 'public'});
    await writeYml('shared/base.yml', {INHERIT: 'common/root.yml'});
    const mkDocsYml = await writeYml(`project/${NAME_MKDOCS_YML}`, {INHERIT: '../shared/base.yml'});

    assert.equal((await readMkDocsYml(mkDocsYml)).site_dir, path.join(root, 'project', 'public'));
  });

  it('should prefer its own site_dir over the inherited one', async function () {
    await writeYml('shared/base.yml', {site_dir: 'public'});
    const mkDocsYml = await writeYml(`project/${NAME_MKDOCS_YML}`, {INHERIT: '../shared/base.yml', site_dir: 'own'});

    assert.equal((await readMkDocsYml(mkDocsYml)).site_dir, path.join(root, 'project', 'own'));
  });

  it('should resolve the dirs of a shared inherited file separately for every project', async function () {
    await writeYml('shared/base.yml', {site_dir: 'public', docs_dir: 'pages'});

    for (const project of ['a', 'b']) {
      const mkDocsYml = await writeYml(`${project}/${NAME_MKDOCS_YML}`, {INHERIT: '../shared/base.yml'});

      const {site_dir: siteDir, docs_dir: docsDir} = await readMkDocsYml(mkDocsYml);
      assert.equal(siteDir, path.join(root, project, 'public'));
      assert.equal(docsDir, path.join(root, project, 'pages'));
    }
  });

  it('should not reuse the resolved site_dir of a project in a project that inherits from it', async function () {
    const parentYml = await writeYml(`parent/${NAME_MKDOCS_YML}`, {site_dir: 'public'});
    const childYml = await writeYml(`child/${NAME_MKDOCS_YML}`, {INHERIT: `../parent/${NAME_MKDOCS_YML}`});

    assert.equal((await readMkDocsYml(parentYml)).site_dir, path.join(root, 'parent', 'public'));
    assert.equal((await readMkDocsYml(childYml)).site_dir, path.join(root, 'child', 'public'));
  });
});
