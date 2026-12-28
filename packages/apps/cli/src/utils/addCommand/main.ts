import type { Command } from 'commander';
import { Argument, Option } from 'commander';
import * as z from 'zod';

import type { CommandOutput } from '../../types';
import type { CommandHandler } from '../../types/CommandHandler';
import type { CommandInputSchema } from '../../types/CommandInputSchema';
import { cliLog } from '../cliLog';

/** An option whose description starts with this is hidden from `--help`: its handler fails naming the replacement. */
export const REMOVED_OPTION_PREFIX = 'Removed:';

type Exit = (code: number) => never;

export type AddCommandDeps = {
  exit?: Exit;
};

type CliValues = Record<string, string | number | boolean>;
/** Commands build their schemas with classic `zod`, so shape fields are classic types, not just `z.core.$ZodType`. */
type FieldShape = Record<string, z.ZodType>;

function unwrapOptional(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
}

function isScalar(schema: z.ZodType): schema is z.ZodString | z.ZodNumber | z.ZodBoolean {
  return schema instanceof z.ZodString || schema instanceof z.ZodNumber || schema instanceof z.ZodBoolean;
}

function acceptsUndefined(schema: z.ZodType) {
  return schema.safeParse(undefined).success;
}

function emitCliError(messages: string[], jsonRequested: boolean, exit: Exit): never {
  cliLog({ messages }, jsonRequested, true);
  exit(1);
}

/** Prints `Invalid input:` with one issue per line, or on one line for `--json`, then exits 1. */
function failInvalidInput(issues: string[], jsonRequested: boolean, exit: Exit): never {
  const messages = jsonRequested
    ? [`Invalid input: ${issues.join('; ')}`]
    : ['Invalid input:', ...issues.map((issue) => `  ${issue}`)];
  emitCliError(messages, jsonRequested, exit);
}

/** Registers scalar schema fields as positional arguments and returns their keys in declaration order. */
function registerArguments(command: Command, argumentsShape: FieldShape): string[] {
  const keys: string[] = [];
  const tokens: string[] = [];
  for (const [key, schema] of Object.entries(argumentsShape)) {
    const inner = unwrapOptional(schema);
    if (!isScalar(inner)) continue;
    const token = acceptsUndefined(schema) ? `[${key}]` : `<${key}>`;
    keys.push(key);
    tokens.push(token);
    command.addArgument(new Argument(token, inner.type));
  }
  command.usage([...tokens, '[options]'].join(' '));
  return keys;
}

/** Registers one schema field as a `--key` option; returns false when its type has no CLI mapping. */
function registerOption(command: Command, key: string, schema: z.ZodType): boolean {
  const inner = unwrapOptional(schema);
  const addOption = acceptsUndefined(schema) ? 'option' : 'requiredOption';
  if (inner instanceof z.ZodEnum) {
    command[addOption](`--${key} <${(inner.options as string[]).join('|')}>`, inner.description);
    return true;
  }
  if (!isScalar(inner)) return false;

  const description = schema.description ?? inner.description ?? '';
  const isRemoved = description.startsWith(REMOVED_OPTION_PREFIX);
  const isValuelessFlag = inner instanceof z.ZodBoolean && (isRemoved || addOption === 'option');
  const flags = isValuelessFlag ? `--${key}` : `--${key} <${inner.type}>`;
  if (isRemoved) {
    command.addOption(new Option(flags, description).hideHelp());
  } else {
    command[addOption](flags, inner.description);
  }
  return true;
}

/** Coerces Commander's raw values to the schema's scalar types, dropping unset or empty ones. */
function toCliValues({
  raw,
  shape,
  jsonRequested,
  exit,
}: {
  raw: Record<string, unknown>;
  shape: FieldShape;
  jsonRequested: boolean;
  exit: Exit;
}): CliValues {
  const values: CliValues = {};
  for (const [key, schema] of Object.entries(shape)) {
    const inner = unwrapOptional(schema);
    const value = raw[key];
    if (value === undefined || value === '' || value === null) continue;

    if (inner instanceof z.ZodBoolean) {
      if (typeof value !== 'boolean') {
        failInvalidInput([`options.${key}: expected boolean from CLI, got ${typeof value}`], jsonRequested, exit);
      }
      values[key] = value;
    } else if (inner instanceof z.ZodNumber) {
      values[key] = typeof value === 'number' ? value : parseFloat(String(value));
    } else if (inner instanceof z.ZodString || inner instanceof z.ZodEnum) {
      values[key] = String(value);
    }
  }
  return values;
}

export function addCommand<
  INPUT_SCHEMA extends CommandInputSchema,
  HANDLER extends CommandHandler<z.infer<INPUT_SCHEMA>, CommandOutput>,
>(
  inputSchema: INPUT_SCHEMA,
  handler: HANDLER,
  commandName: string,
  commandDescription: string,
  deps: AddCommandDeps = {},
) {
  const exit = deps.exit ?? process.exit;

  return async (program: Command) => {
    const command = program.command(commandName).description(commandDescription).showHelpAfterError();
    const optionsShape = inputSchema.shape.options.shape as FieldShape;
    const argumentsShape = inputSchema.shape.arguments.shape as FieldShape;

    const argumentKeys = registerArguments(command, argumentsShape);
    for (const [key, schema] of Object.entries(optionsShape)) {
      if (!registerOption(command, key, schema)) {
        emitCliError([`Unsupported option: key: ${key}, value: ${String(schema)}`], false, exit);
      }
    }

    command.action(async (...argsAndOpts) => {
      const rawOptions = argsAndOpts.at(-2) as Record<string, unknown>;
      const rawArguments = Object.fromEntries(argumentKeys.map((key, index) => [key, argsAndOpts[index]]));
      const jsonRequested = rawOptions.json === true;

      const validatedInput = inputSchema.safeParse({
        options: toCliValues({ raw: rawOptions, shape: optionsShape, jsonRequested, exit }),
        arguments: toCliValues({ raw: rawArguments, shape: argumentsShape, jsonRequested, exit }),
      });
      if (!validatedInput.success) {
        const issues = validatedInput.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
        failInvalidInput(issues, jsonRequested, exit);
      }

      const handlerResult = await handler(validatedInput.data);
      const alreadyPrintedByHandler = handlerResult.success && handlerResult.data.printed === true;
      if (!alreadyPrintedByHandler) {
        cliLog(handlerResult.data, jsonRequested, !handlerResult.success);
      }
      if (!handlerResult.success) {
        exit(1);
      }
    });

    return command;
  };
}
