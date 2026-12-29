import os from 'node:os';
import path from 'node:path';

import {util} from '@appium/support';
import type {AppiumConfig, ExtensionType, NormalizedAppiumConfig} from '@appium/types';
import type {IOutputError} from '@sidvind/better-ajv-errors';
import {lilconfig, type LilconfigResult, type LoaderSync, type Options} from 'lilconfig';
import * as yaml from 'yaml';

import {DRIVER_TYPE, PLUGIN_TYPE} from '../constants.js';
import type {ErrorObject, SchemaObject} from '../schema/ajv.js';
import {SERVER_PROP_NAME} from '../schema/arg-spec.js';
import {formatErrors} from '../schema/format-errors.js';
import {appiumSchema, validate, type AppiumSchema} from '../schema/schema.js';
import {camelCase, getPath, mapKeys, mapValues} from '../utils/index.js';

/**
 * Filenames looked up in each directory while searching for a config file.
 * `lilconfig` does not look for YAML files or for a bare `.appiumrc` on its own,
 * so its default names are kept in their order and the remaining documented ones follow.
 */
const CONFIG_SEARCH_PLACES = Object.freeze([
  'package.json',
  '.appiumrc.json',
  '.appiumrc.js',
  '.appiumrc.cjs',
  '.appiumrc.mjs',
  '.config/appiumrc',
  '.config/appiumrc.json',
  '.config/appiumrc.js',
  '.config/appiumrc.cjs',
  '.config/appiumrc.mjs',
  'appium.config.js',
  'appium.config.cjs',
  'appium.config.mjs',
  '.appiumrc.yaml',
  '.appiumrc.yml',
  '.appiumrc',
]);

/**
 * Result of calling {@link readConfigFile}.
 */
export interface ReadConfigFileResult {
  errors?: ErrorObject[];
  filepath?: string;
  isEmpty?: boolean;
  config?: NormalizedAppiumConfig;
  reason?: string | IOutputError[];
}

/**
 * Options for {@link readConfigFile}.
 */
export interface ReadConfigFileOptions {
  pretty?: boolean;
}

/**
 * This is an `AsyncSearcher` which is inexplicably _not_ exported by the `lilconfig` type definition.
 */
type LilconfigAsyncSearcher = ReturnType<typeof lilconfig>;
type LoadedConfigFile = {result: LilconfigResult; json?: string};

/**
 * Given an optional path, read a config file. Validates the config file.
 *
 * Call {@link validate} if you already have a config object.
 * @public
 * @param filepath - Explicit config path; when omitted, searches with lilconfig
 * @param opts - e.g. `pretty` for formatted validation errors
 * @returns Contains config and filepath, if found, and any errors
 */
export async function readConfigFile(
  filepath?: string,
  opts: ReadConfigFileOptions = {},
): Promise<ReadConfigFileResult> {
  return validateConfigFile(await loadConfigFile(filepath), opts);
}

/** Reads the raw file so driver packages can be identified before config validation. */
export async function loadConfigFile(filepath?: string): Promise<LoadedConfigFile> {
  const rawConfig = new Map<string, string>();
  const loadJson: LoaderSync = (file, content) => {
    const config = jsonLoader(file, content);
    rawConfig.set(file, content);
    return config;
  };
  const options: Options = {
    loaders: {
      '.yaml': yamlLoader as LoaderSync,
      '.yml': yamlLoader as LoaderSync,
      '.json': loadJson,
      noExt: loadJson,
    },
    packageProp: 'appiumConfig',
  };

  const result = filepath
    ? await loadExplicitConfigFile(lilconfig('appium', options), filepath)
    : await searchConfigFile(options);
  return {result, json: result ? rawConfig.get(result.filepath) : undefined};
}

/** Validates and normalizes a loaded file against the startup schema. */
export function validateConfigFile(
  {result, json}: LoadedConfigFile,
  {pretty = true}: ReadConfigFileOptions = {},
  configSchema?: AppiumSchema,
): ReadConfigFileResult {
  if (!result?.filepath || result.isEmpty) {
    return result ?? {};
  }
  const errors = configSchema ? configSchema.validate(result.config) : validate(result.config);
  const schema = configSchema?.getSchema();
  const reason = util.isEmpty(errors)
    ? undefined
    : formatErrors(errors, result.config as Record<string, unknown>, {json, pretty, schema});
  const config = normalizeConfig(result.config as AppiumConfig, configSchema);
  return reason ? {...result, errors, reason, config} : {...result, errors, config};
}

/**
 * Converts schema property names to either the `appiumCliDest` value, if any, or camelCase.
 *
 * @param config - Raw config object as parsed from file
 * @returns New object with camel-cased keys (or CLI `dest` keys).
 */
export function normalizeConfig(config: AppiumConfig, configSchema = appiumSchema): NormalizedAppiumConfig {
  const schema = configSchema.getSchema();
  const isSchemaTypeObject = (schemaObj: SchemaObject | Record<string, unknown> | undefined): boolean =>
    Boolean(
      (schemaObj as SchemaObject | undefined)?.properties || (schemaObj as SchemaObject | undefined)?.type === 'object',
    );

  const normalize = (rootConfig: AppiumConfig, section?: string): Record<string, unknown> => {
    const obj =
      section === undefined ? rootConfig : (getPath(rootConfig, section, rootConfig) as Record<string, unknown>);

    const mappedObj = mapKeys(obj as Record<string, unknown>, (_v, prop) =>
      String(getPath(schema, `properties.server.properties.${prop}.appiumCliDest`, camelCase(String(prop)))),
    );

    return mapValues(mappedObj, (value, property) => {
      const nextSection = section ? `${section}.${property}` : property;
      if (section === SERVER_PROP_NAME && (property === DRIVER_TYPE || property === PLUGIN_TYPE)) {
        return normalizeExtensionArgs(property, value, configSchema);
      }
      // a section of a wrong type is left as it is, because `validate` reports it
      return isNonArrayObject(value) && isSchemaTypeObject((schema as any).properties?.[property])
        ? normalize(rootConfig, nextSection)
        : value;
    });
  };

  return normalize(config) as NormalizedAppiumConfig;
}

/**
 * Matches what the schema accepts as an object.
 * This includes class instances and objects with a custom prototype, which a JS config may export.
 */
function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Renames the args of each extension in `server.driver` or `server.plugin` to their CLI `dest`,
 * so that a driver or plugin receives the same key from a config file as from the command line.
 */
function normalizeExtensionArgs(extType: ExtensionType, extensions: unknown, configSchema: AppiumSchema): unknown {
  if (!util.isPlainObject(extensions)) {
    return extensions;
  }
  return mapValues(extensions as Record<string, unknown>, (extArgs, extName) =>
    util.isPlainObject(extArgs)
      ? mapKeys(
          extArgs as Record<string, unknown>,
          (_v, name) => configSchema.getArgSpec(name, extType, extName)?.rawDest ?? name,
        )
      : extArgs,
  );
}

/**
 * lilconfig loader to handle `.yaml` files
 */
function yamlLoader(filepath: string, content: string): unknown {
  try {
    return yaml.parse(content);
  } catch (e) {
    throw new Error(`The YAML config at '${filepath}' cannot be loaded. Original error: ${(e as Error).message}`, {
      cause: e,
    });
  }
}

/**
 * Adds the JSON config path to parse errors.
 */
function jsonLoader(filepath: string, content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (e) {
    throw new Error(`The JSON config at '${filepath}' cannot be loaded. Original error: ${(e as Error).message}`, {
      cause: e,
    });
  }
}

/**
 * Loads a config file from an explicit path
 *
 * @throws If the file cannot be loaded, or if it has content but no config in it
 */
async function loadExplicitConfigFile(lc: LilconfigAsyncSearcher, filepath: string): Promise<LilconfigResult> {
  let result: LilconfigResult;
  try {
    result = await lc.load(filepath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      (err as NodeJS.ErrnoException).message = `Config file not found at user-provided path: ${filepath}`;
      throw err;
    } else if (err instanceof SyntaxError) {
      // generally invalid JSON
      err.message = `Config file at user-provided path ${filepath} is invalid:\n${err.message}`;
      throw err;
    }
    throw err;
  }
  if (result && !result.isEmpty && result.config == null) {
    throw new Error(`Config file at user-provided path ${filepath} does not contain any Appium configuration`);
  }
  return result;
}

/**
 * Searches for a config file from the current directory up to the home directory or the filesystem root.
 *
 * `lilconfig` skips a blank file but stops at one that parses to no data, such as YAML with only comments.
 * It is asked for one file at a time so that the search can go on past both.
 */
async function searchConfigFile(options: Options): Promise<LilconfigResult> {
  const homeDir = path.resolve(os.homedir());
  let dir = process.cwd();
  while (true) {
    for (const searchPlace of CONFIG_SEARCH_PLACES) {
      const lc = lilconfig('appium', {...options, searchPlaces: [searchPlace], stopDir: dir});
      const result = await lc.search(dir);
      if (result && result.config != null) {
        return result;
      }
    }
    const parentDir = path.dirname(dir);
    if (dir === homeDir || dir === parentDir) {
      return null;
    }
    dir = parentDir;
  }
}
