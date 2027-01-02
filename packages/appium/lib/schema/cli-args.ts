import {util} from '@appium/support';
import {type ArgumentOptions, ArgumentTypeError} from 'argparse';
import type {JSONSchema7, JSONSchema7TypeName} from 'json-schema';

import type {DeferredLogMessage} from '../utils/deferred-log.js';
import {kebabCase} from '../utils/index.js';
import type {ArgSpec} from './arg-spec.js';
import {
  parseCsvLine,
  transformers,
  type AppiumCliTransformerName,
  type AppiumJSONSchemaKeywords,
} from './cli-transformers.js';
import {formatErrors} from './format-errors.js';
import {appiumSchema, type AppiumSchema} from './schema.js';

export type ArgumentDefinitions = Map<[name: string] | [name: string, alias: string], ArgumentOptions>;

type AppiumJSONSchema = AppiumJSONSchemaKeywords & JSONSchema7;
type ArgDef = [[string] | [string, string], ArgumentOptions];

const TYPENAMES: Readonly<Record<string, JSONSchema7TypeName>> = Object.freeze({
  ARRAY: 'array',
  OBJECT: 'object',
  BOOLEAN: 'boolean',
  INTEGER: 'integer',
  NUMBER: 'number',
  NULL: 'null',
  STRING: 'string',
});

const SHORT_ARG_CUTOFF = 3;

/**
 * Converts the finalized, flattened schema representation into
 * `ArgumentDefinitions` for handoff to `argparse`.
 *
 * @param onWarning - Called with the log line when `parseInt` or `parseFloat` drops the rest of a numeric value
 */
export function toParserArgs(
  onWarning?: (message: DeferredLogMessage) => void,
  configSchema = appiumSchema,
): ArgumentDefinitions {
  const flattened = configSchema.flatten().filter(({schema}) => !schema.appiumCliIgnored);
  return new Map(
    flattened.map(({schema, argSpec}) =>
      subSchemaToArgDef(schema as AppiumJSONSchema, argSpec, configSchema, onWarning),
    ),
  );
}

/**
 * Convert an alias (`foo`) to a flag (`--foo`) or short flag (`-f`).
 */
function aliasToFlag(argSpec: ArgSpec, alias?: string): string {
  const {extType, extName, name} = argSpec;
  const arg = alias ?? name;
  const isShort = arg.length < SHORT_ARG_CUTOFF;
  if (extType && extName) {
    return isShort
      ? `--${extType}-${kebabCase(extName)}-${arg}`
      : `--${extType}-${kebabCase(extName)}-${kebabCase(arg)}`;
  }
  return isShort ? `-${arg}` : `--${kebabCase(arg)}`;
}

const screamingSnakeCase = (s: string) => kebabCase(s).replace(/-/g, '_').toUpperCase();

/**
 * Given an argument spec, return a validator/coercer function backed by schema validation.
 */
function getSchemaValidator<Coerced>(
  configSchema: AppiumSchema,
  {ref: schemaId}: ArgSpec,
  coerce: (value: string) => Coerced = (value) => value as Coerced,
): (value: string) => Coerced {
  return (value) => {
    const coerced = coerce(value);
    const errors = configSchema.validate(coerced, schemaId);
    if (util.isEmpty(errors)) {
      return coerced;
    }
    // the error formatter needs the parsed data (not the raw string) to locate errors inside objects
    const data = util.isPlainObject(coerced) ? coerced : value;
    const formattedErrors = formatErrors(errors, data, {schema: configSchema.getSchema(schemaId)});
    const formattedErrorsStr =
      typeof formattedErrors === 'string' ? formattedErrors : formattedErrors.map((e) => e.error).join(', ');
    throw new ArgumentTypeError('\n\n' + formattedErrorsStr);
  };
}

// A long value, or one that could forge or reorder a log line, is withheld. Escaping it
// would change what a filter matches. The parsed digits are a prefix of the value.
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;

function cliNumberMessage(value: string, flag: string): DeferredLogMessage {
  const fallback = `The value of ${flag} was coerced`;
  if (value.length > 100 || CONTROL_CHARACTER.test(value)) {
    return {text: fallback, fallback};
  }
  return {text: `The value '${value}' of ${flag} was coerced`, fallback};
}

// parseInt('4723abc') and parseFloat('7abc') drop the rest of the token without an error
function parseCliNumber(
  value: string,
  parse: (value: string) => number,
  flag: string,
  onWarning?: (message: DeferredLogMessage) => void,
): number {
  const parsed = parse(value);
  if (!Number.isNaN(parsed) && Number(value) !== parsed) {
    onWarning?.(cliNumberMessage(value, flag));
  }
  return parsed;
}

function makeDescription(schema: AppiumJSONSchema): string {
  const {appiumCliDescription, description = '', appiumDeprecated} = schema;
  let desc = appiumCliDescription ?? description;
  if (appiumDeprecated) {
    desc = `[DEPRECATED] ${desc}`;
  }
  return desc;
}

function subSchemaToArgDef(
  subSchema: AppiumJSONSchema,
  argSpec: ArgSpec,
  configSchema: AppiumSchema,
  onWarning?: (message: DeferredLogMessage) => void,
): ArgDef {
  const {type, appiumCliAliases, appiumCliTransformer, enum: enumValues} = subSchema;
  const {name, arg} = argSpec;

  const aliases = [
    aliasToFlag(argSpec),
    ...((appiumCliAliases ?? []) as string[]).map((alias) => aliasToFlag(argSpec, alias)),
  ];

  const argOpts: ArgumentOptions = {
    required: false,
    help: makeDescription(subSchema),
  };

  if (!argSpec.extType) {
    argOpts.dest = argSpec.rawDest;
  }

  let argTypeFunction: ((value: string) => unknown) | undefined;

  switch (type) {
    case TYPENAMES.BOOLEAN: {
      argOpts.action = 'store_const';
      argOpts.const = true;
      break;
    }
    case TYPENAMES.OBJECT: {
      argTypeFunction = getSchemaValidator(configSchema, argSpec, (value: string) => {
        const o = transformers.json(value);
        if (!util.isPlainObject(o)) {
          throw new ArgumentTypeError(
            `'${util.truncateString(JSON.stringify(o), {length: 100})}' must be a plain object`,
          );
        }
        return o;
      });
      break;
    }
    case TYPENAMES.ARRAY: {
      argTypeFunction = parseCsvLine;
      break;
    }
    case TYPENAMES.NUMBER: {
      argTypeFunction = getSchemaValidator(configSchema, argSpec, (v) =>
        parseCliNumber(v, parseFloat, aliases[0], onWarning),
      );
      break;
    }
    case TYPENAMES.INTEGER: {
      argTypeFunction = getSchemaValidator(configSchema, argSpec, (v) =>
        parseCliNumber(v, (s) => parseInt(s, 10), aliases[0], onWarning),
      );
      break;
    }
    case TYPENAMES.STRING: {
      argTypeFunction = getSchemaValidator(configSchema, argSpec);
      break;
    }
    case TYPENAMES.NULL:
    default: {
      throw new TypeError(`Schema property "${arg}": \`${JSON.stringify(type)}\` type unknown or disallowed`);
    }
  }

  if (type !== TYPENAMES.BOOLEAN) {
    argOpts.metavar = screamingSnakeCase(name);
  }

  if (appiumCliTransformer && transformers[appiumCliTransformer as AppiumCliTransformerName]) {
    if (type === TYPENAMES.ARRAY) {
      const csvTransformer = argTypeFunction as (x: string) => string[];
      argTypeFunction = (val) =>
        csvTransformer(val).flatMap((item) => transformers[appiumCliTransformer as AppiumCliTransformerName](item));
    } else {
      const baseFn = argTypeFunction ?? ((value: string) => value);
      const transformer = transformers[appiumCliTransformer as AppiumCliTransformerName];
      argTypeFunction = (value: string) => transformer(baseFn(value) as string);
    }
  }

  if (argTypeFunction) {
    argOpts.type = argTypeFunction;
  }

  if (enumValues && !util.isEmpty(enumValues)) {
    if (type === TYPENAMES.STRING) {
      argOpts.choices = enumValues.map(String);
    } else {
      throw new TypeError(`Problem with schema for ${arg}; \`enum\` is only supported for \`type: 'string'\``);
    }
  }

  const finalAliases = aliases as [string] | [string, string];
  return [finalAliases, argOpts];
}
