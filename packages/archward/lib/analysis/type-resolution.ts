import path from 'node:path';

import type ts from 'typescript';

/**
 * Resolves an import the way TypeScript does, once for each place the file imports `specifier`
 * (each can select another module format). Gives paths with `/` separators, or `undefined`.
 */
export type TypesResolver = (specifier: string, containingFile: string) => Promise<(string | undefined)[]>;

/**
 * Creates a resolver that uses the package's tsconfig. dependency-cruiser resolves to the runtime
 * file (`lodash/chunk.js`), while the types may come from another package (`@types/lodash`).
 */
export function createTypesResolver(packageDir: string, tsconfig: string): TypesResolver {
  let setup: Promise<TypesResolver> | undefined;
  const init = async (): Promise<TypesResolver> => {
    const {default: ts} = await import('typescript');
    const configFile = path.join(packageDir, tsconfig);
    const {options} = ts.parseJsonConfigFileContent(
      ts.readConfigFile(configFile, ts.sys.readFile).config ?? {},
      ts.sys,
      path.dirname(configFile),
    );
    return async (specifier, file) => {
      // under node16/nodenext, the file's format and `resolution-mode` attributes select `import` or `require`
      const impliedNodeFormat = ts.getImpliedNodeFormatForFile(file, undefined, ts.sys, options);
      const source = ts.createSourceFile(
        file,
        ts.sys.readFile(file) ?? '',
        {
          languageVersion: ts.ScriptTarget.Latest,
          impliedNodeFormat,
        },
        true,
      );
      const modes = [...importSites(ts, source, specifier)].map((site) =>
        ts.getModeForUsageLocation(source, site, options),
      );
      return (modes.length ? modes : [impliedNodeFormat]).map((mode) =>
        ts
          .resolveModuleName(specifier, file, options, ts.sys, undefined, undefined, mode)
          .resolvedModule?.resolvedFileName.replaceAll('\\', '/'),
      );
    };
  };
  return async (specifier, containingFile) => {
    setup ??= init();
    return (await setup)(specifier, path.join(packageDir, containingFile));
  };
}

type TypeScript = typeof ts;

function* importSites(tsApi: TypeScript, node: ts.Node, specifier: string): Generator<ts.StringLiteral> {
  if (tsApi.isStringLiteral(node) && node.text === specifier) {
    const {parent} = node;
    if (
      tsApi.isImportDeclaration(parent) ||
      tsApi.isExportDeclaration(parent) ||
      tsApi.isExternalModuleReference(parent) ||
      (tsApi.isLiteralTypeNode(parent) && tsApi.isImportTypeNode(parent.parent))
    ) {
      yield node;
    }
  }
  for (const child of node.getChildren()) {
    yield* importSites(tsApi, child, specifier);
  }
}
