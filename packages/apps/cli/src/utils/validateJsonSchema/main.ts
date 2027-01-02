import { failure, type JsonSchemaValidatorFn, success } from '@lumpcode/core';
import { z } from 'zod';

/** Validates `value` against a plain JSON Schema with Zod's `z.fromJSONSchema`; each issue is prefixed by its dotted path. */
export const validateJsonSchema: JsonSchemaValidatorFn = (schema, value) => {
  let compiled: z.ZodType;
  try {
    compiled = z.fromJSONSchema(schema);
  } catch (error) {
    return failure(`The answerFormat JSON Schema is not supported: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = compiled.safeParse(value);
  if (result.success) return success(result.data);
  return failure(
    result.error.issues
      .map(({ path, message }) => (path.length > 0 ? `${path.map(String).join('.')}: ${message}` : message))
      .join('; '),
  );
};
