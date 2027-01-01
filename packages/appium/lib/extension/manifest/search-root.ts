import path from 'node:path';

import {fs} from '@appium/support';
import {asyncmap} from 'asyncbox';

import {readPackage} from '../../utils/index.js';

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/**
 * Finds the installed packages that a project declares as dependencies, wherever they were hoisted to.
 *
 * Packages are looked up by directory rather than resolved as modules, because `exports` may hide `package.json`.
 *
 * @param projectRoot - Directory containing the `package.json` of the project
 * @param concurrency - Maximum number of packages to look up in parallel
 * @returns Paths to the `package.json` of each installed dependency, and the names of the required ones which are missing
 * @throws `Error` if the `package.json` of the project cannot be read
 */
export async function findDeclaredPackageJsons(
  projectRoot: string,
  concurrency: number,
): Promise<{pkgJsonPaths: string[]; missingNames: string[]}> {
  const realProjectRoot = await fs.realpath(projectRoot);
  const pkg = await readPackage({cwd: realProjectRoot, normalize: false});
  const names = [...new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))];
  const paths = await asyncmap(names, (name) => findInstalledPackageJson(realProjectRoot, name), {concurrency});
  return {
    pkgJsonPaths: paths.filter((pkgJsonPath) => pkgJsonPath !== undefined),
    missingNames: names.filter((name, i) => !paths[i] && !(name in (pkg.optionalDependencies ?? {}))),
  };
}

async function findInstalledPackageJson(fromDir: string, pkgName: string): Promise<string | undefined> {
  const pkgJsonPath = path.join(fromDir, 'node_modules', pkgName, 'package.json');
  if (await fs.exists(pkgJsonPath)) {
    return pkgJsonPath;
  }
  const parentDir = path.dirname(fromDir);
  return parentDir === fromDir ? undefined : await findInstalledPackageJson(parentDir, pkgName);
}
