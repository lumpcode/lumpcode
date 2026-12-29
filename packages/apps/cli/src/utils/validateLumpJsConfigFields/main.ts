import { type Failure, failure, type Success, success } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import { isCommandFileRef } from '../lumpConfigPathRef';

export const MIGRATE_0_12_DOCS_URL = 'https://www.lumpcode.com/docs/reference/migrate-0-12';

export const WORKFLOW_REQUIRED = 'workflow is required.';

export const MAX_PARALLEL_RUNS_INVALID = 'maxParallelRuns must be a positive integer';

export const CONTEXTS_REQUIRED = 'contexts is required: a list of contexts or a function returning one.';

/** A lump field removed in 0.12.0 and what replaces it (plain text, lower case, no final period). */
export type RemovedLumpField = { field: string; replacement: string };

/** Fields removed in 0.12.0: present in a lump config, they fail the load. */
export const REMOVED_IN_0_12: readonly RemovedLumpField[] = [
  { field: 'steps', replacement: "write the lump's work as workflow" },
  { field: 'prompt', replacement: 'call agent.prompt() inside workflow' },
  { field: 'registerCommands', replacement: 'delete it: presets and command modules load on first use' },
  { field: 'skipCommitAndPush', replacement: 'return { push: false } from the workflow; mode: "shared" to try a lump' },
  { field: 'setupFn', replacement: 'run that code at the start of workflow and return what it records as variables' },
  { field: 'teardownFn', replacement: 'run it in a finally block in workflow' },
  { field: 'postSetupWorkspaceFn', replacement: 'use prepare() in config.ts; envFiles and refreshCommand prepare every worktree' },
  { field: 'postSetupWorkspaceCommand', replacement: 'use prepare() in config.ts; envFiles and refreshCommand prepare every worktree' },
  { field: 'postTeardownWorkspaceFn', replacement: 'use finish() in config.ts (or followup() for long-lived listeners)' },
  { field: 'postTeardownWorkspaceCommand', replacement: 'use finish() in config.ts (or followup() for long-lived listeners)' },
  { field: 'getContextListFn', replacement: 'contexts (the same function; call files() instead of reading codeBasePaths)' },
  { field: 'contextMatchFn', replacement: 'contexts: matchFiles(...) from lumpcode' },
  { field: 'contextListJson', replacement: 'contexts: a list of contexts, fromPathTemplate(...) from lumpcode, or a function that reads the file' },
  { field: 'contextOptionsFn', replacement: 'fromPathTemplate(template, { options }) from lumpcode, or options on each context' },
  { field: 'command', replacement: 'agent: { command }' },
];

/** One line naming every removed field found, with its replacement, and the migration link. */
export function removedFieldsMessage(found: readonly RemovedLumpField[]): string {
  const list = found.map(({ field, replacement }) => `${field} (${replacement})`).join(', ');
  return `Lump fields removed in 0.12.0: ${list}. See ${MIGRATE_0_12_DOCS_URL}`;
}

export const AGENT_COMMAND_FILE_PATH = 'agent.command takes a preset tag or an imported command module, not a file path: '
  + 'import the module in config.ts and pass it, for example: '
  + "import * as myAgent from './agents/my-agent.ts'";

export function invalidAgentMessage(key: string): string {
  return `agent must be { command, model, extraArgs, options }: ${key} is invalid`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatInvalidValue(value: unknown): string {
  if (typeof value === 'number') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The lump's `agent` shape: undefined when valid, else the failure line. */
function agentFieldError(agent: unknown): string | undefined {
  if (agent === undefined) return undefined;
  if (!isPlainObject(agent)) return invalidAgentMessage('agent');
  const { command, model, extraArgs, options } = agent;
  if (typeof command === 'string' && isCommandFileRef(command)) return AGENT_COMMAND_FILE_PATH;
  const commandOk = command === undefined
    || (typeof command === 'string' && command.length > 0)
    || (isPlainObject(command) && typeof command.command === 'function');
  if (!commandOk) return invalidAgentMessage('command');
  if (model !== undefined && typeof model !== 'string') return invalidAgentMessage('model');
  if (extraArgs !== undefined
    && (!Array.isArray(extraArgs) || !extraArgs.every((arg) => typeof arg === 'string'))) {
    return invalidAgentMessage('extraArgs');
  }
  if (options !== undefined && !isPlainObject(options)) return invalidAgentMessage('options');
  return undefined;
}

/** Fields that take a function: a string there is a 0.11 module path. */
export const MODULE_PATH_FIELDS: readonly string[] = [
  'prepare',
  'workflow',
  'finish',
  'contexts',
  'disabled',
  'followup',
];

/** One line naming every function field given a module path, with an import example for the first. */
export function modulePathFieldsMessage(found: readonly { field: string; value: string }[]): string {
  const list = found.map(({ field, value }) => `${field} ('${value}')`).join(', ');
  const [first] = found;
  return `Function fields take a function since 0.12.0, not a module path: ${list}. `
    + `Import the module in config.ts and pass the function, for example: import ${first.field} from '${first.value}'. `
    + `See ${MIGRATE_0_12_DOCS_URL}`;
}

/**
 * Fails, first failure wins, on removed fields, then a bad `agent`, then module path strings in function fields,
 * then a `maxParallelRuns` that is not a positive integer, then a non-function `prepare`, `finish`, `followup`, or `commitMessage`,
 * then a missing `workflow`, then a missing `contexts`, then a `contexts` that is neither a list nor a function.
 * Unknown keys and `lumpVariables` keys are never checked.
 */
export function validateLumpJsConfigFields(input: {
  config: LumpJsConfig;
  lumpName: string;
  localConfigFolderPath: string;
}): Success<LumpJsConfig> | Failure<string> {
  const { config } = input;
  const fields = config as unknown as Record<string, unknown>;

  const removed = REMOVED_IN_0_12.filter(({ field }) => fields[field] !== undefined);
  if (removed.length > 0) return failure(removedFieldsMessage(removed));

  const agentError = agentFieldError(fields.agent);
  if (agentError !== undefined) return failure(agentError);

  const modulePaths = MODULE_PATH_FIELDS.flatMap((field) => {
    const value = fields[field];
    return typeof value === 'string' ? [{ field, value }] : [];
  });
  if (modulePaths.length > 0) return failure(modulePathFieldsMessage(modulePaths));

  const { maxParallelRuns } = fields;
  if (maxParallelRuns !== undefined && !(typeof maxParallelRuns === 'number' && Number.isInteger(maxParallelRuns) && maxParallelRuns >= 1)) {
    return failure(`${MAX_PARALLEL_RUNS_INVALID} (got ${formatInvalidValue(maxParallelRuns)}).`);
  }

  if (fields.prepare !== undefined && typeof fields.prepare !== 'function') {
    return failure('prepare must be a function.');
  }

  if (fields.finish !== undefined && typeof fields.finish !== 'function') {
    return failure('finish must be a function.');
  }

  if (fields.followup !== undefined && typeof fields.followup !== 'function') {
    return failure('followup must be a function.');
  }

  if (fields.commitMessage !== undefined && typeof fields.commitMessage !== 'function') {
    return failure('commitMessage must be a function.');
  }

  if (config.workflow === undefined) {
    return failure(WORKFLOW_REQUIRED);
  }

  const { contexts } = fields;
  if (contexts === undefined) return failure(CONTEXTS_REQUIRED);
  if (!Array.isArray(contexts) && typeof contexts !== 'function') {
    const kind = contexts === null ? 'null' : typeof contexts;
    return failure(`contexts must be a list of contexts or a function (got ${kind}).`);
  }
  return success(config);
}
