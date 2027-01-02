import path from 'node:path';

import type {DriverType, PluginType} from '@appium/types';
import type {CliExtensionSubcommand} from 'appium/types/index.js';
import {ArgumentParser} from 'argparse';
import type {SubArgumentParserOptions, SubparsersAction} from 'argparse';

import {
  DRIVER_TYPE,
  EXT_SEARCH_ROOT_ARG,
  EXT_SUBCOMMAND_DOCTOR,
  EXT_SUBCOMMAND_INSTALL,
  EXT_SUBCOMMAND_LIST,
  EXT_SUBCOMMAND_RUN,
  EXT_SUBCOMMAND_UNINSTALL,
  EXT_SUBCOMMAND_UPDATE,
  PLUGIN_TYPE,
  SERVER_SUBCOMMAND,
  SETUP_SUBCOMMAND,
} from '../constants.js';
import {APPIUM_VER} from '../helpers/build.js';
import {transformers} from '../schema/cli-transformers.js';
import type {ArgumentDefinitions} from '../schema/index.js';
import {appiumSchema} from '../schema/schema.js';
import type {DeferredLogMessage} from '../utils/deferred-log.js';
import {setPath} from '../utils/index.js';
import {extSearchRootArg, getExtensionArgs, getServerArgs} from './args.js';
import {
  DEFAULT_PLUGINS,
  determinePlatformName,
  getPresetDrivers,
  SUBCOMMAND_BROWSER,
  SUBCOMMAND_DESKTOP,
  SUBCOMMAND_MOBILE,
  SUBCOMMAND_RESET,
} from './setup-command.js';

export const EXTRA_ARGS = 'extraArgs';

/**
 * If the parsed args do not contain any of these values, then we
 * will automatically inject the `server` subcommand.
 */
const NON_SERVER_ARGS = Object.freeze(
  new Set([SETUP_SUBCOMMAND, DRIVER_TYPE, PLUGIN_TYPE, SERVER_SUBCOMMAND, '-h', '--help', '-v', '--version']),
);

const LIST_ALIASES = ['ls'];

type LooseArgsMap = {[key: string]: any};
type TransformedArgsMap = LooseArgsMap & {[EXTRA_ARGS]: string[]};

/**
 * A wrapper around `argparse`
 *
 * - Handles instantiation, configuration, and monkeypatching of an
 *    `ArgumentParser` instance for Appium server and its extensions
 * - Handles error conditions, messages, and exit behavior
 */
export class ArgParser {
  readonly prog: string;
  readonly debug: boolean;
  readonly parser: ArgumentParser;
  readonly rawArgs: ArgumentDefinitions;
  readonly parse_args: ArgParser['parseArgs'];
  // set only while a parse runs; argparse calls the type functions synchronously
  private pendingMessages?: DeferredLogMessage[];

  /**
   * @param debug - if true, throw instead of exiting on parse errors
   * @param configSchema - schema for this Appium startup
   */
  constructor(
    debug = false,
    private readonly configSchema = appiumSchema,
  ) {
    const prog = process.argv[1] ? path.basename(process.argv[1]) : 'appium';
    const parser = new ArgumentParser({
      add_help: true,
      description:
        'A webdriver-compatible server that facilitates automation of web, mobile, and other ' +
        'types of apps across various platforms.',
      prog,
    });

    ArgParser._patchExit(parser);

    this.prog = prog;

    this.debug = debug;

    this.parser = parser;

    parser.add_argument('-v', '--version', {
      action: 'version',
      version: APPIUM_VER,
    });

    const subParsers = parser.add_subparsers({dest: 'subcommand'});

    // add the 'server' subcommand, and store the raw arguments on the parser
    // object as a way for other parts of the code to work with the arguments
    // conceptually rather than just through argparse
    const serverArgs = this._addServerToParser(subParsers, (message) => this.pendingMessages?.push(message));

    this.rawArgs = serverArgs;

    // add the 'driver' and 'plugin' subcommands
    ArgParser._addExtensionCommandsToParser(subParsers);

    // add the 'setup' command
    ArgParser._addSetupToParser(subParsers);

    // backwards compatibility / drop-in wrapper
    this.parse_args = this.parseArgs;
  }

  /**
   * Normalizes server arg keys from schema names to parser destination names.
   *
   * This mutates and returns the same object.
   */
  static normalizeServerArgs<T extends LooseArgsMap>(obj: T, configSchema = appiumSchema): T {
    const mutableObj = obj as LooseArgsMap;
    for (const spec of configSchema.getAllArgSpecs().values()) {
      if (!spec.extType && mutableObj[spec.name] !== undefined && spec.rawDest !== spec.name) {
        mutableObj[spec.rawDest] = mutableObj[spec.name] ?? mutableObj[spec.rawDest];
        delete mutableObj[spec.name];
      }
    }
    return obj;
  }

  /**
   * Given an object full of arguments as returned by `argparser.parse_args`,
   * expand the ones for extensions into a nested object structure and rename
   * keys to match the intended destination.
   *
   * E.g., `{'driver-foo-bar': baz}` becomes `{driver: {foo: {bar: 'baz'}}}`
   */
  private _transformParsedArgs(args: LooseArgsMap, unknownArgs: string[] = []): TransformedArgsMap {
    const result = Object.entries(args).reduce((unpacked: LooseArgsMap, [key, value]) => {
      const spec = this.configSchema.getArgSpec(key);
      if (value !== undefined && spec) {
        const {dest} = spec;
        setPath(unpacked as Record<string, unknown>, dest, value);
      } else {
        // this could be anything that isn't a server arg
        unpacked[key] = value;
      }
      return unpacked;
    }, {} as LooseArgsMap);
    result[EXTRA_ARGS] = unknownArgs;
    return result as TransformedArgsMap;
  }

  /**
   * Patches the `exit()` method of the parser to throw an error, so we can handle it manually.
   */
  private static _patchExit(parser: ArgumentParser): void {
    parser.exit = (code, msg) => {
      if (code) {
        throw new Error(msg);
      }
      process.exit();
    };
  }

  /**
   * Adds the `server` subcommand parser and returns its argument definitions.
   */
  private _addServerToParser(
    subParser: SubparsersAction,
    onWarning: (message: DeferredLogMessage) => void,
  ): ArgumentDefinitions {
    const serverParser = subParser.add_parser('server', {
      add_help: true,
      help: 'Start an Appium server',
      description: 'Start an Appium server (the "server" subcommand is optional)',
    });

    ArgParser._patchExit(serverParser);

    const serverArgs = getServerArgs(onWarning, this.configSchema);
    for (const [flagsOrNames, opts] of serverArgs) {
      // @ts-ignore TS doesn't like the spread operator here.
      serverParser.add_argument(...flagsOrNames, {...opts});
    }

    return serverArgs;
  }

  /**
   * Adds extension sub-sub-commands to `driver`/`plugin` subcommands
   */
  private static _addExtensionCommandsToParser(subParser: SubparsersAction): void {
    for (const type of [DRIVER_TYPE, PLUGIN_TYPE] as [DriverType, PluginType]) {
      const extParser = subParser.add_parser(type, {
        add_help: true,
        help: `Manage Appium ${type}s`,
        description: `Manage Appium ${type}s using various subcommands`,
      });

      ArgParser._patchExit(extParser);

      const extSubParsers = extParser.add_subparsers({
        dest: `${type}Command`,
      });
      const extensionArgs = getExtensionArgs();
      const parserSpecs: {
        command: CliExtensionSubcommand;
        args: ArgumentDefinitions;
        help: string;
        aliases?: SubArgumentParserOptions['aliases'];
      }[] = [
        {
          command: EXT_SUBCOMMAND_LIST,
          args: extensionArgs[type].list,
          help: `List available and installed ${type}s`,
          aliases: LIST_ALIASES,
        },
        {
          command: EXT_SUBCOMMAND_INSTALL,
          args: extensionArgs[type].install,
          help: `Install a ${type}`,
        },
        {
          command: EXT_SUBCOMMAND_UNINSTALL,
          args: extensionArgs[type].uninstall,
          help: `Uninstall a ${type}`,
        },
        {
          command: EXT_SUBCOMMAND_UPDATE,
          args: extensionArgs[type].update,
          help: `Update one or more installed ${type}s to the latest version`,
        },
        {
          command: EXT_SUBCOMMAND_RUN,
          args: extensionArgs[type].run,
          help: `Run a script (if available) from the given ${type}`,
        },
        {
          command: EXT_SUBCOMMAND_DOCTOR,
          args: extensionArgs[type].doctor,
          help: `Run doctor checks (if available) for the given ${type}`,
        },
      ];

      for (const {command, args, help, aliases} of parserSpecs) {
        const parser = extSubParsers.add_parser(command, {help, aliases: aliases ?? []});

        ArgParser._patchExit(parser);

        for (const [flagsOrNames, opts] of args) {
          // add_argument mutates params so make sure to send in copies instead
          if (flagsOrNames.length === 2) {
            parser.add_argument(flagsOrNames[0], flagsOrNames[1], {...opts});
          } else {
            parser.add_argument(flagsOrNames[0], {...opts});
          }
        }
      }
    }
  }

  /**
   * Add subcommand and sub-sub commands for 'setup' subcommand.
   */
  private static _addSetupToParser(subParser: SubparsersAction): void {
    const setupParser = subParser.add_parser('setup', {
      add_help: true,
      help: 'Batch install or uninstall Appium drivers and plugins',
      description:
        `Install a preset of official drivers/plugins compatible with the current host platform ` +
        `(${determinePlatformName()}). Existing drivers/plugins will remain. The default preset ` +
        `is "mobile". Providing the special "reset" subcommand will instead uninstall all ` +
        `drivers and plugins, and remove their related manifest files.`,
    });

    ArgParser._patchExit(setupParser);
    const extSubParsers = setupParser.add_subparsers({
      dest: `setupCommand`,
    });

    const defaultPluginsString = DEFAULT_PLUGINS.join(', ');
    const parserSpecs = [
      {
        command: SUBCOMMAND_MOBILE,
        help:
          `The preset for mobile devices ` +
          `(drivers: ${getPresetDrivers(SUBCOMMAND_MOBILE).join(',')}; plugins: ${defaultPluginsString})`,
      },
      {
        command: SUBCOMMAND_BROWSER,
        help:
          `The preset for desktop browsers ` +
          `(drivers: ${getPresetDrivers(SUBCOMMAND_BROWSER).join(',')}; plugins: ${defaultPluginsString})`,
      },
      {
        command: SUBCOMMAND_DESKTOP,
        help:
          `The preset for desktop applications ` +
          `(drivers: ${getPresetDrivers(SUBCOMMAND_DESKTOP).join(',')}; plugins: ${defaultPluginsString})`,
      },
      {
        command: SUBCOMMAND_RESET,
        help: 'Remove all installed drivers and plugins',
      },
    ];

    for (const {command, help} of parserSpecs) {
      const parser = extSubParsers.add_parser(command, {help});
      ArgParser._patchExit(parser);
    }
  }

  /**
   * Parses CLI args and returns Appium's normalized argument object.
   *
   * If no explicit subcommand is provided, this injects `server`.
   * `parse_args` is a backwards-compatible alias of this method.
   * Warnings produced while parsing are discarded. {@link ArgParser.parseArgsWithWarnings} returns them.
   */
  parseArgs(args: string[] = process.argv.slice(2)): TransformedArgsMap {
    return this.parseArgsWithWarnings(args).args;
  }

  /**
   * Same as {@link ArgParser.parseArgs}, but also returns the log lines this parse produced,
   * so the caller can log them once logging is set up.
   *
   * @returns The parsed arguments and the log lines this parse produced
   */
  parseArgsWithWarnings(args: string[] = process.argv.slice(2)): {
    args: TransformedArgsMap;
    warnings: DeferredLogMessage[];
  } {
    const warnings: DeferredLogMessage[] = [];
    this.pendingMessages = warnings;
    try {
      return {args: this._parseArgs(args), warnings};
    } finally {
      this.pendingMessages = undefined;
    }
  }

  private _parseArgs(args: string[]): TransformedArgsMap {
    if (!NON_SERVER_ARGS.has(args[0])) {
      args.unshift(SERVER_SUBCOMMAND);
    }

    try {
      const parsed = this.parser.parse_known_args(args);
      const [knownArgs, unknownArgs] = parsed;
      // XXX: you'd think that argparse, when given an alias for a subcommand,
      // would set this value to the original subcommand name, but it doesn't.
      if (LIST_ALIASES.includes(knownArgs?.driverCommand)) {
        knownArgs.driverCommand = EXT_SUBCOMMAND_LIST;
      } else if (LIST_ALIASES.includes(knownArgs?.pluginCommand)) {
        knownArgs.pluginCommand = EXT_SUBCOMMAND_LIST;
      }
      if (unknownArgs?.length && (knownArgs.driverCommand === 'run' || knownArgs.pluginCommand === 'run')) {
        return this._transformParsedArgs(knownArgs, unknownArgs);
      } else if (unknownArgs?.length) {
        if (knownArgs.allowUnknownArgs) {
          // eslint-disable-next-line no-console
          console.error(
            `[WARN] Ignoring unrecognized arguments because '--allow-unknown-args' is set: ${unknownArgs.join(' ')}`,
          );
          return this._transformParsedArgs(knownArgs);
        }
        throw new Error(`[ERROR] Unrecognized arguments: ${unknownArgs.join(' ')}`);
      }
      return this._transformParsedArgs(knownArgs);
    } catch (err) {
      if (this.debug) {
        throw err;
      }
      // this isn't tested via unit tests (we use `debug: true`) so may escape coverage.

      /* istanbul ignore next */
      {
        // eslint-disable-next-line no-console
        console.error(); // need an extra space since argparse prints usage.
        // eslint-disable-next-line no-console
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    }
  }
}

/**
 * Creates and returns an `ArgParser` after finalizing schema state.
 */
export async function getParser(debug = false, configSchema = appiumSchema): Promise<ArgParser> {
  await configSchema.finalize();
  return new ArgParser(debug, configSchema);
}

/** Reads server config and driver selectors before the final parser knows extension-specific options. */
export function getCliServerSelection(
  args: string[] = process.argv.slice(2),
): {configFile?: string; useDrivers?: string[]; help?: boolean} | undefined {
  if (NON_SERVER_ARGS.has(args[0]) && args[0] !== SERVER_SUBCOMMAND) {
    return;
  }
  const parser = new ArgumentParser({add_help: false, allow_abbrev: false, exit_on_error: false});
  parser.add_argument('--config', {dest: 'configFile'});
  parser.add_argument('--use-drivers', {dest: 'useDrivers', type: transformers.csv});
  parser.add_argument('-h', '--help', {action: 'store_true'});
  try {
    const [selection] = parser.parse_known_args(args);
    return selection;
  } catch {
    // Leave argument errors to the full CLI parser and its normal error reporting.
    return;
  }
}

/**
 * Reads `--ext-search-root` on its own, because the full parser needs the schemas of all extensions, including the
 * ones this argument adds.
 *
 * Commands without this argument and invalid values yield `undefined`. The full parser reports them later.
 */
export function parseExtSearchRoot(args: string[] = process.argv.slice(2)): string | undefined {
  const opts = {add_help: false, exit_on_error: false};
  const parser = new ArgumentParser(opts);
  const subParsers = parser.add_subparsers();
  const [argOptions] = extSearchRootArg.values();

  subParsers.add_parser(SERVER_SUBCOMMAND, opts).add_argument(EXT_SEARCH_ROOT_ARG, {...argOptions});
  for (const [type, commands] of Object.entries(getExtensionArgs())) {
    const extSubParsers = subParsers.add_parser(type, opts).add_subparsers();
    for (const [command, definitions] of Object.entries(commands)) {
      if ([...definitions.keys()].some(([flag]) => flag === EXT_SEARCH_ROOT_ARG)) {
        const aliases = command === EXT_SUBCOMMAND_LIST ? LIST_ALIASES : [];
        extSubParsers.add_parser(command, {...opts, aliases}).add_argument(EXT_SEARCH_ROOT_ARG, {...argOptions});
      }
    }
  }

  try {
    const [{extSearchRoot}] = parser.parse_known_args(
      NON_SERVER_ARGS.has(args[0]) ? args : [SERVER_SUBCOMMAND, ...args],
    );
    return extSearchRoot;
  } catch {
    return undefined;
  }
}
