import type { Failure } from './Failure';
import type { JsonObject } from './Json';
import type { MaybePromise } from './MaybePromise';
import type { Success } from './Success';

/** A Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType): validates and emits its JSON Schema. */
export interface StandardJsonSchema<T = unknown> {
  readonly '~standard': {
    readonly version: 1;
    readonly validate: (value: unknown) => MaybePromise<
      | { readonly value: T; readonly issues?: undefined }
      | {
        readonly issues: ReadonlyArray<{
          readonly message: string;
          readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
        }>;
      }
    >;
    readonly jsonSchema: {
      readonly input: (options: { readonly target: 'draft-2020-12' }) => Record<string, unknown>;
    };
  };
}

/** A plain JSON Schema or a Standard JSON Schema, bare or with its repair `retries`. */
export type AnswerFormat<S = StandardJsonSchema | JsonObject> =
  | S
  | {
    schema: S;
    /** Repair turns on exit-0 parse/schema mismatch. Default 2; 0 disables retries. */
    retries?: number;
  };

/** Validates a value against a plain JSON Schema; success carries the validated data. */
export type JsonSchemaValidatorFn = (
  schema: JsonObject,
  value: unknown,
) => MaybePromise<Success<unknown> | Failure<string>>;
