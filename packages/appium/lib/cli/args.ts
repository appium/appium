import {util} from '@appium/support';
import type {ExtensionType} from '@appium/types';
import type {CliExtensionSubcommand} from 'appium/types/index.js';
import {ArgumentTypeError} from 'argparse';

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
} from '../constants.js';
import {INSTALL_TYPES} from '../extension/manifest/index.js';
import {type ArgumentDefinitions, toParserArgs} from '../schema/cli-args.js';
import type {AppiumSchema} from '../schema/schema.js';
import type {DeferredLogMessage} from '../utils/deferred-log.js';

const DRIVER_EXAMPLE = 'xcuitest';
const PLUGIN_EXAMPLE = 'images';

/**
 * This is necessary because we pass the array into `argparse`. `argparse` is bad and mutates things. We don't want that.
 * Bad `argparse`! Bad!
 */
const INSTALL_TYPES_ARRAY = [...INSTALL_TYPES];

/** Also read by `parseExtSearchRoot`, before the parser with all arguments can be created. */
export const extSearchRootArg: ArgumentDefinitions = new Map([
  [
    [EXT_SEARCH_ROOT_ARG],
    {
      dest: 'extSearchRoot',
      type: (value: string) => {
        if (!value) {
          throw new ArgumentTypeError('the path must not be empty');
        }
        return value;
      },
      required: false,
      help: 'Path to a Node.js project whose dependencies are searched for more drivers and plugins',
    },
  ],
]);

const EXTENSION_TYPES = new Set<ExtensionType>([DRIVER_TYPE, PLUGIN_TYPE]);

// this set of args works for both drivers and plugins ('extensions')
const globalExtensionArgs: ArgumentDefinitions = new Map([
  [
    ['--json'],
    {
      required: false,
      default: false,
      action: 'store_true',
      help: 'Return output in JSON format',
      dest: 'json',
    },
  ],
]);

/**
 * Returns CLI argument definitions for extension commands by extension type.
 *
 * The result is memoized because parser setup is static across process lifetime.
 */
export const getExtensionArgs = util.memoize(function getExtensionArgs(): Record<
  ExtensionType,
  Record<CliExtensionSubcommand, ArgumentDefinitions>
> {
  const extensionArgs = {} as Record<ExtensionType, Record<CliExtensionSubcommand, ArgumentDefinitions>>;
  for (const type of EXTENSION_TYPES) {
    extensionArgs[type] = {
      [EXT_SUBCOMMAND_LIST]: makeListArgs(type),
      [EXT_SUBCOMMAND_INSTALL]: makeInstallArgs(type),
      [EXT_SUBCOMMAND_UNINSTALL]: makeUninstallArgs(type),
      [EXT_SUBCOMMAND_UPDATE]: makeUpdateArgs(type),
      [EXT_SUBCOMMAND_RUN]: makeRunArgs(type),
      [EXT_SUBCOMMAND_DOCTOR]: makeDoctorArgs(type),
    };
  }
  return extensionArgs;
});

/**
 * Returns CLI argument definitions for the `server` command.
 *
 * This includes schema-derived options and additional CLI-only options which
 * are intentionally disallowed in config files.
 *
 * @param onWarning - Called with the log line when a numeric server argument is coerced
 */
export function getServerArgs(
  onWarning?: (message: DeferredLogMessage) => void,
  configSchema?: AppiumSchema,
): ArgumentDefinitions {
  return new Map([...toParserArgs(onWarning, configSchema), ...serverArgsDisallowedInConfig]);
}

/**
 * Builds options for the `list` subcommand for an extension type.
 */
function makeListArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    ...extSearchRootArg,
    [
      ['--installed'],
      {
        required: false,
        default: false,
        action: 'store_true',
        help: `List only installed ${type}s`,
        dest: 'showInstalled',
      },
    ],
    [
      ['--updates'],
      {
        required: false,
        default: false,
        action: 'store_true',
        help: `Show information about available ${type} updates`,
        dest: 'showUpdates',
      },
    ],
    [
      ['--verbose'],
      {
        required: false,
        default: false,
        action: 'store_true',
        help: `Show more information about each ${type}`,
        dest: 'verbose',
      },
    ],
  ]);
}

/**
 * Builds options for the `install` subcommand for an extension type.
 */
function makeInstallArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    [
      [type],
      {
        type: 'str',
        help:
          `Name of the ${type} to install, for example: ` + (type === DRIVER_TYPE ? DRIVER_EXAMPLE : PLUGIN_EXAMPLE),
      },
    ],
    [
      ['--source'],
      {
        required: false,
        default: null,
        choices: INSTALL_TYPES_ARRAY,
        help:
          `Where to look for the ${type} if it is not one of Appium's official ` +
          `${type}s. Possible values: ${INSTALL_TYPES_ARRAY.join(', ')}`,
        dest: 'installType',
      },
    ],
    [
      ['--package'],
      {
        required: false,
        default: null,
        type: 'str',
        help: `The Node.js package name of the ${type}. ` + `Required if "source" is set to "git" or "github".`,
        dest: 'packageName',
      },
    ],
  ]);
}

/**
 * Builds options for the `uninstall` subcommand for an extension type.
 */
function makeUninstallArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    [
      [type],
      {
        type: 'str',
        help:
          `Short name or npm package name of the ${type} to uninstall, for example: ` +
          (type === DRIVER_TYPE ? DRIVER_EXAMPLE : PLUGIN_EXAMPLE),
      },
    ],
  ]);
}

/**
 * Builds options for the `doctor` subcommand for an extension type.
 */
function makeDoctorArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    [
      [type],
      {
        type: 'str',
        help:
          `Short name or npm package name of the ${type} to run doctor checks for, for example: ` +
          (type === DRIVER_TYPE ? DRIVER_EXAMPLE : PLUGIN_EXAMPLE),
      },
    ],
  ]);
}

/**
 * Builds options for the `update` subcommand for an extension type.
 */
function makeUpdateArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    [
      [type],
      {
        type: 'str',
        help:
          `Short name or npm package name of the ${type} to update, or "installed" to update all installed ${type}s. ` +
          `To see available ${type} updates, run "appium ${type} list --installed --updates". ` +
          'For example: ' +
          (type === DRIVER_TYPE ? DRIVER_EXAMPLE : PLUGIN_EXAMPLE),
      },
    ],
    [
      ['--unsafe'],
      {
        required: false,
        default: false,
        action: 'store_true',
        help: 'Include any available major revision updates, which may have breaking changes',
      },
    ],
  ]);
}

/**
 * Builds options for the `run` subcommand for an extension type.
 */
function makeRunArgs(type: ExtensionType): ArgumentDefinitions {
  return new Map([
    ...globalExtensionArgs,
    [
      [type],
      {
        type: 'str',
        help:
          `Short name or npm package name of the ${type} to run a script from, for example: ` +
          (type === DRIVER_TYPE ? DRIVER_EXAMPLE : PLUGIN_EXAMPLE),
      },
    ],
    [
      ['scriptName'],
      {
        default: null,
        nargs: '?',
        type: 'str',
        help:
          `Name of the ${type} script to run. If not provided, return a list ` +
          `of available scripts for this ${type}.`,
      },
    ],
  ]);
}

/**
 * These don't make sense in the context of a config file for obvious reasons.
 */
const serverArgsDisallowedInConfig: ArgumentDefinitions = new Map([
  ...extSearchRootArg,
  [
    ['--show-build-info'],
    {
      dest: 'showBuildInfo',
      action: 'store_const',
      const: true,
      required: false,
      help: 'Show info about the Appium build and exit',
    },
  ],
  [
    ['--show-debug-info'],
    {
      dest: 'showDebugInfo',
      action: 'store_const',
      const: true,
      required: false,
      help: 'Show debug info about the current Appium deployment and exit',
    },
  ],
  [
    ['--show-config'],
    {
      dest: 'showConfig',
      action: 'store_const',
      const: true,
      required: false,
      help: 'Show the current Appium configuration and exit',
    },
  ],
  [
    ['--config'],
    {
      dest: 'configFile',
      type: 'str',
      required: false,
      help: 'Explicit path to Appium configuration file',
    },
  ],
]);
