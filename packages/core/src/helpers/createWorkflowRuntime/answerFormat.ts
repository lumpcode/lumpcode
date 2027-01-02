import type {
  AnswerFormat,
  Failure,
  JsonObject,
  JsonSchemaValidatorFn,
  StandardJsonSchema,
  Success,
} from '../../types';
import { failure, success } from '../../utils';

const DEFAULT_RETRIES = 2;

export type NormalizedAnswerFormat = {
  answerSchema: JsonObject;
  retries: number;
  validate: (value: unknown) => Promise<Success<unknown> | Failure<string>>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** ArkType types are callable functions carrying `~standard`. */
function isSchemaObject(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) || (typeof value === 'function' && '~standard' in value);
}

function formatIssues(
  issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>,
): string {
  return issues
    .map(({ message, path }) => {
      const segments = (path ?? []).map((segment) => String(isPlainObject(segment) ? segment.key : segment));
      return segments.length > 0 ? `${segments.join('.')}: ${message}` : message;
    })
    .join('; ');
}

function standardSchemaValidator(schema: StandardJsonSchema): NormalizedAnswerFormat['validate'] {
  return async (value) => {
    const result = await schema['~standard'].validate(value);
    return result.issues === undefined ? success(result.value) : failure(formatIssues(result.issues));
  };
}

function resolveStandardSchema(schema: Record<string, unknown>): Pick<NormalizedAnswerFormat, 'answerSchema' | 'validate'> {
  const standard = schema['~standard'] as Partial<StandardJsonSchema['~standard']> | undefined;
  if (
    !isPlainObject(standard)
    || standard.version !== 1
    || typeof standard.validate !== 'function'
    || typeof standard.jsonSchema?.input !== 'function'
  ) {
    throw new Error(
      'answerFormat requires a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) or a plain JSON Schema object.',
    );
  }
  const answerSchema = standard.jsonSchema.input({ target: 'draft-2020-12' }) as JsonObject;
  return { answerSchema, validate: standardSchemaValidator(schema as unknown as StandardJsonSchema) };
}

/** Checks an `answerFormat` before any process runs; throws on an unusable value. */
export function normalizeAnswerFormat(
  format: AnswerFormat,
  validateJsonSchema: JsonSchemaValidatorFn | undefined,
): NormalizedAnswerFormat {
  if (!isSchemaObject(format)) {
    throw new Error('answerFormat must be a JSON Schema object, a Standard JSON Schema, or { schema, retries }.');
  }
  const wrapped = 'schema' in format && format.schema !== undefined;
  const schema: unknown = wrapped ? format.schema : format;
  const retries: unknown = wrapped ? (format as { retries?: unknown }).retries ?? DEFAULT_RETRIES : DEFAULT_RETRIES;
  if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0) {
    throw new Error(`answerFormat retries must be a non-negative integer; got ${String(retries)}.`);
  }
  if (!isSchemaObject(schema)) {
    throw new Error('answerFormat schema must be a JSON Schema object or a Standard JSON Schema.');
  }
  if ('~standard' in schema) return { ...resolveStandardSchema(schema), retries };
  if (validateJsonSchema === undefined) {
    throw new Error(
      'A plain JSON Schema answerFormat needs a validateJsonSchema validator from the host; pass one or use a Standard JSON Schema.',
    );
  }
  const answerSchema = schema as JsonObject;
  return {
    answerSchema,
    retries,
    validate: async (value) => validateJsonSchema(answerSchema, value),
  };
}

const FENCE = /^```[\w-]*\r?\n([\s\S]*?)\r?\n?```$/;

function parseJson(answer: string): Success<unknown> | Failure<string> {
  const trimmed = answer.trim();
  try {
    return success(JSON.parse(trimmed));
  } catch (error) {
    const fenced = FENCE.exec(trimmed);
    if (fenced) {
      try {
        return success(JSON.parse(fenced[1]!));
      } catch {
        // Report the error of the unfenced parse below.
      }
    }
    return failure(`The answer is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Parses the answer as JSON (one outer markdown fence allowed) and validates it. */
export async function parseAndValidateAnswer(
  answer: string,
  format: NormalizedAnswerFormat,
): Promise<Success<unknown> | Failure<string>> {
  const parsed = parseJson(answer);
  if (!parsed.success) return parsed;
  return format.validate(parsed.data);
}

export function buildRepairPrompt(error: string, answerSchema: JsonObject): string {
  return [
    `Your previous answer did not match the required JSON Schema: ${error}`,
    'Do not edit files or run tools. Reply with ONLY a valid JSON value matching this schema:',
    JSON.stringify(answerSchema),
  ].join('\n');
}
