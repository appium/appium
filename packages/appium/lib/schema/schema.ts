import {AsyncLocalStorage} from 'node:async_hooks';
import path from 'node:path';

import {AppiumConfigJsonSchema} from '@appium/schema';
import {util} from '@appium/support';
import type {ExtensionType} from '@appium/types';

import {DRIVER_TYPE, PLUGIN_TYPE} from '../constants.js';
import {bindAll, kebabCase, omitKeys, setPath} from '../utils/index.js';
import {addFormats, Ajv} from './ajv.js';
import type {AjvInstance, ErrorObject, SchemaObject, ValidateFunction} from './ajv.js';
import {APPIUM_CONFIG_SCHEMA_ID, ArgSpec, SERVER_PROP_NAME} from './arg-spec.js';
import {keywords} from './keywords.js';

type StrictSchemaObject = SchemaObject & {additionalProperties: false};
type FlattenedSchema = {schema: SchemaObject; argSpec: ArgSpec}[];
type ArgSpecDefaultValue = ArgSpec['defaultValue'];
type NestedArgSpecDefaultValue = Record<string, Record<string, ArgSpecDefaultValue>>;
type DefaultValues<Flattened extends boolean | undefined> = Record<
  string,
  // oxlint-disable-next-line typescript/no-redundant-type-constituents
  Flattened extends true ? ArgSpecDefaultValue : ArgSpecDefaultValue | NestedArgSpecDefaultValue
>;
type AllowedSchemaExtension = '.json' | '.js' | '.cjs';

/**
 * Key/value pairs go in... but they don't come out.
 */
export class RoachHotelMap<K, V> extends Map<K, V> {
  override set(key: K, value: V): this {
    if (this.has(key)) {
      throw new Error(`${String(key)} is already set`);
    }
    return super.set(key, value);
  }

  override delete(_key: K): boolean {
    return false;
  }

  override clear(): void {
    throw new Error(`Cannot clear RoachHotelMap`);
  }
}

export const ALLOWED_SCHEMA_EXTENSIONS = Object.freeze(new Set<AllowedSchemaExtension>(['.json', '.js', '.cjs']));

const SCHEMA_KEY = '$schema';

interface SchemaState {
  argSpecs: RoachHotelMap<string, ArgSpec>;
  registeredSchemas: Record<ExtensionType, Map<string, SchemaObject>>;
  ajv: AjvInstance;
  finalizedSchemas: Record<string, StrictSchemaObject> | null;
}

export class AppiumSchema {
  static #instance: AppiumSchema;
  readonly #context = new AsyncLocalStorage<{state?: SchemaState}>();
  #activeStartups = 0;
  #standalone = AppiumSchema.createState();

  private constructor() {}

  /**
   * Returns a singleton instance.
   */
  static create(): AppiumSchema {
    if (!AppiumSchema.#instance) {
      const instance = new AppiumSchema();
      AppiumSchema.#instance = instance;
      bindAll(instance, [
        'withNewSchema',
        'forStandaloneSchema',
        'captureExtensionDefaults',
        'finalize',
        'flatten',
        'getAllArgSpecs',
        'getArgSpec',
        'getDefaults',
        'getDefaultsForExtension',
        'getSchema',
        'hasArgSpec',
        'isFinalized',
        'registerSchema',
        'hasRegisteredSchema',
        'reset',
        'validate',
      ]);
    }
    return AppiumSchema.#instance;
  }

  /**
   * Returns `true` if filename extension is an allowed schema extension.
   */
  static isAllowedSchemaFileExtension(filename: string): boolean {
    return ALLOWED_SCHEMA_EXTENSIONS.has(path.extname(filename) as AllowedSchemaExtension);
  }

  /**
   * Returns `true` if schema is a plain object and not async.
   */
  static isSupportedSchemaType(schema: any): schema is SchemaObject {
    return util.isPlainObject(schema) && (schema as any).$async !== true;
  }

  /** Runs startup with independent schemas while preserving the first finalized standalone schema. */
  async withNewSchema<T>(initialize: () => Promise<T>): Promise<T> {
    const scope: {state?: SchemaState} = {state: AppiumSchema.createState()};
    this.#activeStartups++;
    try {
      return await this.#context.run(scope, initialize);
    } finally {
      // HTTP listeners inherit this scope and can outlive startup. Release the temporary
      // state so public schema helpers in their callbacks use the standalone schema.
      delete scope.state;
      // On Node 22, leaving the store enabled keeps promise hooks active across the process.
      // Wait for overlapping initializations to finish before releasing this store.
      this.#activeStartups--;
      if (!this.#activeStartups) {
        this.#context.disable();
      }
    }
  }

  /** Keeps the public API independent of the startup context inherited by extension code. */
  forStandaloneSchema<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args) =>
      this.#state === this.#standalone ? fn(...args) : this.#context.run({state: this.#standalone}, fn, ...args);
  }

  /** Copy the active startup registry, excluding installed drivers replaced by a package path. */
  forResolvedDrivers(driverNames: Iterable<string>): AppiumSchema {
    const schema = new AppiumSchema();
    const installed = this.#state.registeredSchemas;
    const target = schema.#state.registeredSchemas;
    target[DRIVER_TYPE] = new Map(installed[DRIVER_TYPE]);
    target[PLUGIN_TYPE] = new Map(installed[PLUGIN_TYPE]);
    for (const name of driverNames) {
      target[DRIVER_TYPE].delete(kebabCase(name));
    }
    return schema;
  }

  /** Keeps session-time lookups tied to the server that loaded the extension. */
  captureExtensionDefaults(): AppiumSchema['getDefaultsForExtension'] {
    const state = this.#state;
    return (type, name) => AppiumSchema.extensionDefaults(state, type, name);
  }

  /**
   * Returns `true` if a schema has been registered for extension type/name.
   */
  hasRegisteredSchema(extType: ExtensionType, extName: string): boolean {
    return this.#state.registeredSchemas[extType].has(extName);
  }

  /**
   * Returns `true` if this instance has been finalized.
   */
  isFinalized(): boolean {
    return Boolean(this.#state.finalizedSchemas);
  }

  /**
   * Returns map of known argument specs.
   */
  getAllArgSpecs(): ReadonlyMap<string, ArgSpec> {
    return this.#state.argSpecs;
  }

  /**
   * Finalizes all registered schemas into Ajv and generates arg-spec lookups.
   */
  async finalize(): Promise<Readonly<Record<string, StrictSchemaObject>>> {
    const state = this.#state;
    if (state.finalizedSchemas) {
      return state.finalizedSchemas;
    }

    const {ajv, argSpecs, registeredSchemas} = state;
    const baseSchema = structuredClone(AppiumConfigJsonSchema) as any;

    const addArgSpecs = (schema: Record<string, any>, extType?: ExtensionType, extName?: string): void => {
      for (const [propName, propSchema] of Object.entries(schema)) {
        const argSpec = ArgSpec.create(propName, {
          dest: (propSchema as any).appiumCliDest,
          defaultValue: (propSchema as any).default,
          extType,
          extName,
        });
        argSpecs.set(argSpec.arg, argSpec);
      }
    };

    addArgSpecs(omitKeys(baseSchema.properties.server.properties, [DRIVER_TYPE, PLUGIN_TYPE]));

    const finalizedSchemas: Record<string, StrictSchemaObject> = {};

    for (const [extType, extensionSchemas] of Object.entries(registeredSchemas) as Array<
      [ExtensionType, Map<string, SchemaObject>]
    >) {
      for (const [extName, schema] of extensionSchemas.entries()) {
        const $ref = ArgSpec.toSchemaBaseRef(extType, extName);
        // Clone rather than mutate the registered schema in place: extensions whose schema is
        // freshly re-parsed on every manifest reload (an inline object, as opposed to one
        // `import()`ed from a file, which Node's module cache returns by the same reference every
        // time) would otherwise stop deep-equaling their own registered copy on a later
        // `registerSchema()` call, once this injects `$id`/`additionalProperties` -- causing a
        // false "conflicts with an existing schema" error and dropping the extension entirely.
        const finalizedSchema = structuredClone(schema) as StrictSchemaObject;
        (finalizedSchema as any).$id = $ref;
        (finalizedSchema as any).additionalProperties = false;
        baseSchema.properties.server.properties[extType].properties[extName] = {
          $ref,
          $comment: extName,
        };
        await ajv.validateSchema(finalizedSchema, true);
        addArgSpecs((finalizedSchema as any).properties, extType, extName);
        ajv.addSchema(finalizedSchema, $ref);
        finalizedSchemas[$ref] = finalizedSchema;
      }
    }

    const finalSchema = baseSchema as StrictSchemaObject;

    ajv.addSchema(finalSchema, APPIUM_CONFIG_SCHEMA_ID);
    finalizedSchemas[APPIUM_CONFIG_SCHEMA_ID] = finalSchema;
    await ajv.validateSchema(finalSchema, true);
    state.finalizedSchemas = finalizedSchemas;
    // Config validation runs after finalization. Callers need this schema to diagnose a failed init().
    if (!this.#standalone.finalizedSchemas) {
      this.#standalone = state;
    }
    return Object.freeze(finalizedSchemas);
  }

  /**
   * Resets this instance to initial state.
   */
  reset(): void {
    Object.assign(this.#state, AppiumSchema.createState());
  }

  /**
   * Registers an extension schema.
   */
  async registerSchema(extType: ExtensionType, extName: string, schema: SchemaObject): Promise<void> {
    if (!(extType && extName) || schema === undefined) {
      throw new TypeError('Expected extension type, extension name, and a defined schema');
    }
    if (!AppiumSchema.isSupportedSchemaType(schema)) {
      throw new SchemaUnsupportedSchemaError(schema, extType, extName);
    }
    const {ajv, registeredSchemas} = this.#state;
    const normalizedExtName = kebabCase(extName);
    if (this.hasRegisteredSchema(extType, normalizedExtName)) {
      if (util.isEqual(registeredSchemas[extType].get(normalizedExtName), schema)) {
        return;
      }
      throw new SchemaNameConflictError(extType, extName);
    }
    await ajv.validateSchema(schema, true);
    registeredSchemas[extType].set(normalizedExtName, schema);
  }

  /**
   * Returns an `ArgSpec` for argument name/ext context, if present.
   */
  getArgSpec(name: string, extType?: ExtensionType, extName?: string): ArgSpec | undefined {
    return this.#state.argSpecs.get(ArgSpec.toArg(name, extType, extName));
  }

  /**
   * Returns `true` if an `ArgSpec` exists for argument name/ext context.
   */
  hasArgSpec(name: string, extType?: ExtensionType, extName?: string): boolean {
    return this.#state.argSpecs.has(ArgSpec.toArg(name, extType, extName));
  }

  /**
   * Returns default values for all args, flattened or nested.
   */
  getDefaults<Flattened extends boolean | undefined = true>(flatten = true as Flattened): DefaultValues<Flattened> {
    if (!this.isFinalized()) {
      throw new SchemaFinalizationError();
    }

    const reducer = flatten
      ? (defaults: any, {defaultValue, dest}: ArgSpec) => {
          if (defaultValue !== undefined) {
            defaults[dest] = defaultValue;
          }
          return defaults;
        }
      : (defaults: any, {defaultValue, dest}: ArgSpec) => {
          if (defaultValue !== undefined) {
            setPath(defaults as Record<string, unknown>, dest, defaultValue);
          }
          return defaults;
        };

    const retval = {} as DefaultValues<Flattened>;
    return [...this.#state.argSpecs.values()].reduce(reducer, retval);
  }

  /**
   * Returns flattened defaults for a specific extension.
   */
  getDefaultsForExtension(extType: ExtensionType, extName: string): Record<string, ArgSpecDefaultValue> {
    return AppiumSchema.extensionDefaults(this.#state, extType, extName);
  }

  /**
   * Flattens finalized schemas into schema + argSpec tuples.
   */
  flatten(): FlattenedSchema {
    const schema = this.getSchema() as any;
    const stack: {properties: Record<string, any>; prefix: string[]}[] = [{properties: schema.properties, prefix: []}];
    const flattened: FlattenedSchema = [];

    for (const {properties, prefix} of stack) {
      const pairs = Object.entries(properties);
      for (const [key, value] of pairs) {
        if (key === SCHEMA_KEY) {
          continue;
        }
        const {properties, $ref} = value as any;
        if (properties) {
          stack.push({properties, prefix: key === SERVER_PROP_NAME ? [] : [...prefix, key]});
        } else if ($ref) {
          let refSchema: any;
          try {
            refSchema = this.getSchema($ref);
          } catch {
            throw new SchemaUnknownSchemaError($ref);
          }
          const {normalizedExtName} = ArgSpec.extensionInfoFromRootSchemaId($ref);
          if (!normalizedExtName) {
            throw new ReferenceError(`Could not determine extension name from schema ID ${$ref}. This is a bug.`);
          }
          stack.push({
            properties: refSchema.properties,
            prefix: [...prefix, key, normalizedExtName],
          });
        } else if (key !== DRIVER_TYPE && key !== PLUGIN_TYPE) {
          const [extType, extName] = prefix;
          const argSpec = this.getArgSpec(key, extType as ExtensionType, extName);
          if (!argSpec) {
            throw new ReferenceError(
              `Unknown argument with key ${key}, extType ${extType} and extName ${extName}. This is a bug.`,
            );
          }
          flattened.push({schema: structuredClone(value as SchemaObject), argSpec});
        }
      }
    }
    return flattened;
  }

  /**
   * Returns schema by ID (default: base Appium schema).
   */
  getSchema(ref = APPIUM_CONFIG_SCHEMA_ID): SchemaObject {
    return this._getValidator(ref).schema as SchemaObject;
  }

  /**
   * Validates a value against schema by ID/reference.
   */
  validate(value: any, ref = APPIUM_CONFIG_SCHEMA_ID): ErrorObject[] {
    const validator = this._getValidator(ref);
    return !validator(value) && Array.isArray(validator.errors) ? [...validator.errors] : [];
  }

  get #state(): SchemaState {
    return this.#context.getStore()?.state ?? this.#standalone;
  }

  private static extensionDefaults(
    state: SchemaState,
    extType: ExtensionType,
    extName: string,
  ): Record<string, ArgSpecDefaultValue> {
    if (!state.finalizedSchemas) {
      throw new SchemaFinalizationError();
    }
    const defaults: Record<string, ArgSpecDefaultValue> = {};
    for (const spec of state.argSpecs.values()) {
      if (spec.extType === extType && spec.extName === extName && spec.defaultValue !== undefined) {
        defaults[spec.rawDest] = spec.defaultValue;
      }
    }
    return defaults;
  }

  private static createState(): SchemaState {
    const ajv = addFormats(new Ajv({allErrors: true}));
    for (const keyword of Object.values(keywords)) {
      ajv.addKeyword(keyword);
    }
    return {
      argSpecs: new RoachHotelMap(),
      registeredSchemas: {[DRIVER_TYPE]: new Map(), [PLUGIN_TYPE]: new Map()},
      ajv,
      finalizedSchemas: null,
    };
  }

  /**
   * Retrieves schema validator function from Ajv.
   */
  private _getValidator(id = APPIUM_CONFIG_SCHEMA_ID): ValidateFunction {
    const validator = this.#state.ajv.getSchema(id);
    if (!validator) {
      if (id === APPIUM_CONFIG_SCHEMA_ID) {
        throw new SchemaFinalizationError();
      }
      throw new SchemaUnknownSchemaError(id);
    }
    return validator;
  }
}

export class SchemaFinalizationError extends Error {
  readonly code = 'APPIUMERR_SCHEMA_FINALIZATION' as const;
  constructor() {
    super('Schema not yet finalized; `finalize()` must be called first.');
  }
}

/**
 * Thrown when a unique extension schema name conflicts with an existing one.
 */
export class SchemaNameConflictError extends Error {
  readonly code = 'APPIUMERR_SCHEMA_NAME_CONFLICT' as const;
  readonly data: Readonly<{extType: ExtensionType; extName: string}>;
  constructor(extType: ExtensionType, extName: string) {
    super(`Name for ${extType} schema "${extName}" conflicts with an existing schema`);
    this.data = {extType, extName};
  }
}

/**
 * Thrown when requested schema ID is unknown to Ajv.
 */
export class SchemaUnknownSchemaError extends ReferenceError {
  readonly code = 'APPIUMERR_SCHEMA_UNKNOWN_SCHEMA' as const;
  readonly data: Readonly<{schemaId: string}>;
  constructor(schemaId: string) {
    super(`Unknown schema: "${schemaId}"`);
    this.data = {schemaId};
  }
}

/**
 * Thrown when provided schema type is unsupported (boolean/async/non-object).
 */
export class SchemaUnsupportedSchemaError extends TypeError {
  readonly code = 'APPIUMERR_SCHEMA_UNSUPPORTED_SCHEMA' as const;
  readonly data: Readonly<{schema: any; extType: ExtensionType; extName: string}>;

  constructor(schema: any, extType: ExtensionType, extName: string) {
    super(
      (() => {
        const msg = `Unsupported schema from ${extType} "${extName}":`;
        if (typeof schema === 'boolean') {
          return `${msg} schema cannot be a boolean`;
        }
        if (util.isPlainObject(schema)) {
          if ((schema as any).$async) {
            return `${msg} schema cannot be an async schema`;
          }
          throw new TypeError(
            `schema IS supported; this error should not be thrown (this is a bug). value of schema: ${JSON.stringify(
              schema,
            )}`,
          );
        }
        return `${msg} schema must be a plain object without a true "$async" property`;
      })(),
    );
    this.data = {schema, extType, extName};
  }
}

export const appiumSchema = AppiumSchema.create();

export const {
  withNewSchema,
  forStandaloneSchema,
  captureExtensionDefaults,
  registerSchema,
  getAllArgSpecs,
  getArgSpec,
  hasArgSpec,
  isFinalized,
  finalize: finalizeSchema,
  reset: resetSchema,
  validate,
  getSchema,
  flatten: flattenSchema,
  getDefaults: getDefaultsForSchema,
  getDefaultsForExtension,
} = appiumSchema;

export const {isAllowedSchemaFileExtension} = AppiumSchema;
