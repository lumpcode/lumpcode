import type { Failure, JsonObject, Success } from '@lumpcode/core';

/** Validates `value` against a plain JSON Schema (Zod `z.fromJSONSchema`). Not implemented yet: agent-answer-format. */
export async function validateJsonSchema(
  _schema: JsonObject,
  _value: unknown,
): Promise<Success<unknown> | Failure<string>> {
  throw new Error('not implemented');
}
