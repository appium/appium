import {util} from '@appium/support';
import type {Constraint} from '@appium/types';

import {log} from '../helpers/logger.js';

/** Category for non-fatal warnings emitted during capability constraint validation. */
export type ValidationWarningCode = 'deprecated' | 'coercion';

/** Warning emitted during capability constraint validation without failing validation. */
export type ValidationWarning = {
  /** Capability name associated with the warning. */
  capability: string;
  /** Warning category. */
  code: ValidationWarningCode;
  /** Human-readable warning message. */
  message: string;
};

/** Structured result returned by {@linkcode Validator.validateWithWarnings}. */
export type ValidationResult = {
  /** Map of capability names to validation error reasons, or `null` when valid. */
  errors: Record<string, string[]> | null;
  /** Non-fatal warnings collected during validation. */
  warnings: ValidationWarning[];
};

type ValidatorFn = (value: any, options: any, key: string, warn: (warning: ValidationWarning) => void) => string | null;

export class Validator {
  private readonly _validators: Record<keyof Constraint, ValidatorFn> = {
    isString: (value: any, options?: any): string | null => {
      if (value === undefined || options == null) {
        return null;
      }

      if (typeof value === 'string') {
        return options ? null : 'must not be of type string';
      }

      return options ? 'must be of type string' : null;
    },
    isNumber: (value: any, options: any, key: string, warn: (warning: ValidationWarning) => void): string | null => {
      if (value === undefined || options == null) {
        return null;
      }

      if (typeof value === 'number') {
        return options ? null : 'must not be of type number';
      }

      // allow a string value
      if (options && typeof value === 'string' && !isNaN(Number(value))) {
        warn({
          capability: key,
          code: 'coercion',
          message: 'Number capability passed in as string. Functionality may be compromised.',
        });
        return null;
      }

      return options ? 'must be of type number' : null;
    },
    isBoolean: (value: any, options?: any): string | null => {
      if (value === undefined || options == null) {
        return null;
      }

      if (typeof value === 'boolean') {
        return options ? null : 'must not be of type boolean';
      }

      // allow a string value
      if (options && typeof value === 'string' && ['true', 'false', ''].includes(value)) {
        return null;
      }

      return options ? 'must be of type boolean' : null;
    },
    isObject: (value: any, options?: any): string | null => {
      if (value === undefined || options == null) {
        return null;
      }

      if (util.isPlainObject(value)) {
        return options ? null : 'must not be a plain object';
      }

      return options ? 'must be a plain object' : null;
    },
    isArray: (value: any, options?: any): string | null => {
      if (value === undefined || options == null) {
        return null;
      }

      if (Array.isArray(value)) {
        return options ? null : 'must not be of type array';
      }

      return options ? 'must be of type array' : null;
    },
    deprecated: (value: any, options: any, key: string, warn: (warning: ValidationWarning) => void): string | null => {
      if (value !== undefined && options) {
        warn({
          capability: key,
          code: 'deprecated',
          message:
            `The '${key}' capability has been deprecated and must not be used anymore. ` +
            `Please check the driver documentation for possible alternatives.`,
        });
      }
      return null;
    },
    inclusion: (value: any, options?: any): string | null => {
      if (value === undefined || !options) {
        return null;
      }
      const optionsArr = Array.isArray(options) ? options : [options];
      if (optionsArr.some((opt) => opt === value)) {
        return null;
      }
      return `must be contained by ${JSON.stringify(optionsArr)}`;
    },
    inclusionCaseInsensitive: (value: any, options?: any): string | null => {
      if (value === undefined || !options) {
        return null;
      }
      const optionsArr = Array.isArray(options) ? options : [options];
      if (optionsArr.some((opt) => String(opt).toLowerCase() === String(value).toLowerCase())) {
        return null;
      }
      return `must be contained by ${JSON.stringify(optionsArr)}`;
    },
    presence: (value: any, options?: any): string | null => {
      if (!options) {
        return null;
      }
      if (value === undefined) {
        return 'is required to be present';
      }
      return options.allowEmpty || !isBlank(value) ? null : 'must not be empty or blank';
    },
  };

  /**
   * Validates values against constraints and logs any non-fatal warnings.
   */
  validate(values: Record<string, any>, constraints: Record<string, Constraint>): Record<string, string[]> | null {
    const {errors, warnings} = this.validateWithWarnings(values, constraints);
    for (const warning of warnings) {
      log.warn(warning.message);
    }
    return errors;
  }

  /**
   * Validates values against constraints and returns both errors and warnings without logging.
   */
  validateWithWarnings(values: Record<string, any>, constraints: Record<string, Constraint>): ValidationResult {
    const result: Record<string, string[]> = {};
    const warnings: ValidationWarning[] = [];
    const recordWarning = (warning: ValidationWarning) => {
      warnings.push(warning);
    };
    for (const [key, constraint] of Object.entries(constraints)) {
      const value = values[key];
      for (const [validatorName, options] of Object.entries(constraint)) {
        if (!(validatorName in this._validators)) {
          continue;
        }

        const validationError = this._validators[validatorName as keyof Constraint](value, options, key, recordWarning);
        if (validationError == null) {
          continue;
        }

        if (key in result) {
          result[key].push(validationError);
        } else {
          result[key] = [validationError];
        }
      }
    }
    return {
      errors: util.isEmpty(result) ? null : result,
      warnings,
    };
  }
}

export const validator = new Validator();

/** Unlike `util.isEmpty`, never treats a number or a boolean as blank */
function isBlank(value: unknown): boolean {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return false;
  }
  return util.isEmpty(typeof value === 'string' ? value.trim() : value);
}
