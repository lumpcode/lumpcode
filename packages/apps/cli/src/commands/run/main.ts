import { execAsync, failure, type Logger, success } from '@lumpcode/core';
import * as z from 'zod';

import { globalConfigFolderPath, localConfigFolderPath } from '../../constants';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import {
  applyLumpConfigDefaults,
  authoringVersionWarnings,
  commandFailure,
  commitSharedRunReview,
  createCliLogger,
  getJsConfigFromLumpName,
  installRunAbortHandlers,
  lumpAuthoringPackages,
  promptSharedRunReview,
  readProjectLocalConfig,
  resolveEffectiveDiscoveryBranch,
  retainLumpcodeLogs,
  runIndependentLumpExecution,
  type RunIndependentLumpExecutionFn,
  type RunIndependentLumpExecutionOutput,
  runLumpFromJsConfigFailureMessage,
  runLumpFromLumpName,
  type RunLumpFromLumpNameSuccess,
  sweepSessions,
  writeAuthoringTypes,
} from '../../utils';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    discoveryBranch: z
      .string()
      .optional()
      .describe('Discovery branch override (dedicated mode; must be listed in primaryBranches)'),
    contextName: z
      .string()
      .optional()
      .describe(
        'Run this context when it is toDo and its dependsOnContexts are finished. Ignores priority',
      ),
  }),
  arguments: z.object({
    lumpName: z.string().describe('The name of the lump to run'),
  }),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: RunLumpFromLumpNameSuccess | RunIndependentLumpExecutionOutput;
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  /** Dedicated mode's flow (unit tests inject a fake). */
  runIndependentLumpExecution?: RunIndependentLumpExecutionFn;
  /** The session sweep before planning (unit tests inject a fake). */
  sweepSessions?: typeof sweepSessions;
}

/** Grace before a second interrupt is forced: the executor kills its calls and removes its worktree first. */
const DEDICATED_ABORT_GRACE_MS = 30_000;
const RUN_SUCCESS_MESSAGE = 'SUCCESS: Lump run successfully';

/** The parsed options and the project's local config, shared by both modes. */
type RunRequest = {
  injections: Injections;
  lumpName: string;
  discoveryBranch: string | undefined;
  contextName: string | undefined;
  json: boolean;
  cliVerbose: boolean;
  localConfig: ResolvedProjectLocalConfig;
  /** Set when `.lumpcode/.types/` could not be written; warned, never fatal. */
  typesWarning: string | undefined;
};

type RunResult = Awaited<ReturnType<ReturnType<typeof handlerMaker>>>;

const writeLiveStep = (text: string) => {
  process.stdout.write(text);
};

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Log retention, then the session sweep (it hands what it takes to a child); neither failure stops the run. */
async function cleanUpBeforePlanning(request: RunRequest, logger: Logger): Promise<void> {
  const { projectRoot, globalConfigFolderPath } = request.injections;
  const { projectName, logRetention } = request.localConfig;
  try {
    const retained = await retainLumpcodeLogs({ projectRoot, projectName, globalConfigFolderPath, maxAgeDays: logRetention?.maxAgeDays, logger });
    if (!retained.success) logger.warn(`log retention failed: ${retained.data}`);
  } catch (error: unknown) {
    logger.warn(`log retention failed: ${describeError(error)}`);
  }
  try {
    await (request.injections.sweepSessions ?? sweepSessions)({ projectRoot, globalConfigFolderPath, projectName, logger });
  } catch (error: unknown) {
    logger.warn(`Session sweep failed: ${describeError(error)}`);
  }
}

/**
 * Dedicated mode: plans and executes one LumpExecution in this process, worker or not.
 * Branch discovery runs in a child so planning loads no user code in this process.
 */
async function runDedicated(request: RunRequest): Promise<RunResult> {
  const { injections, lumpName, json } = request;
  if (request.typesWarning) createCliLogger({ json }).warn(request.typesWarning);
  const runner = injections.runIndependentLumpExecution ?? runIndependentLumpExecution;
  const verbose = request.cliVerbose || !!request.localConfig.verbose;
  const logger = createJsonSafeWarningLogger(createCliLogger({ verbose, json }), json);
  const abortController = new AbortController();
  const disposeAbortHandlers = installRunAbortHandlers({ abortController, logger, forceExitGraceMs: DEDICATED_ABORT_GRACE_MS });
  try {
    await cleanUpBeforePlanning(request, logger);
    const ran = await runner({
      lumpName,
      projectRoot: injections.projectRoot,
      globalConfigFolderPath: injections.globalConfigFolderPath,
      logger,
      signal: abortController.signal,
      verbose,
      liveStepWrite: writeLiveStep,
      ...(request.discoveryBranch !== undefined ? { discoveryBranch: request.discoveryBranch } : {}),
      ...(request.contextName !== undefined ? { contextName: request.contextName } : {}),
    });
    return ran.success ? dedicatedRunResult(ran.data, lumpName) : commandFailure(ran.data);
  } finally {
    disposeAbortHandlers();
  }
}

/** A dedicated LumpExecution's summary: pushed or nothing to do succeeds, failed or cancelled fails. */
function dedicatedRunResult(out: RunIndependentLumpExecutionOutput, lumpName: string): RunResult {
  if (out.kind === 'disabled') return success({ messages: [out.message], data: out });
  if (out.kind === 'nothingToDo') return success({ messages: [...out.notes, out.message], data: out });
  const { lumpExecution, result } = out;
  const summary = `LumpExecution ${lumpExecution.id} ${result.status}: lump ${lumpName}, `
    + `contexts ${(result.ranContexts ?? lumpExecution.contextNames).join(', ') || '(none)'}`
    + `${result.branch ? `, branch ${result.branch}` : ''}${result.message ? ` (${result.message})` : ''}`;
  if (result.status === 'pushed') return success({ messages: [summary, RUN_SUCCESS_MESSAGE], data: out });
  if (result.status === 'nothingToDo') return success({ messages: [summary], data: out });
  return failure({ messages: [summary], data: out });
}

function createJsonSafeWarningLogger(baseLogger: Logger, json: boolean): Logger {
  if (!json) return baseLogger;
  const logger: Logger = {
    ...baseLogger,
    warn: (message) => void process.stderr.write(`[lumpcode] ${message}\n`),
    child: () => logger,
  };
  return logger;
}

/** Shared mode, run under the abort handlers: warnings and clean-up first, then the lump in this checkout. */
async function runSharedLump(input: { request: RunRequest; logger: Logger; signal: AbortSignal }) {
  const { request, logger, signal } = input;
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = request.injections;
  const { lumpName } = request;
  if (request.typesWarning) logger.warn(request.typesWarning);
  for (const warning of authoringVersionWarnings(lumpAuthoringPackages({ localConfigFolderPath, lumpName }))) {
    if (request.json) process.stderr.write(`${warning}\n`);
    else logger.warn(warning);
  }
  await cleanUpBeforePlanning(request, logger);
  return runLumpFromLumpName({
    lumpName,
    localConfigFolderPath,
    globalConfigFolderPath,
    sourceProjectRoot: projectRoot,
    logger,
    localConfig: request.localConfig,
    discoveryBranchOpt: request.discoveryBranch,
    signal,
    contextName: request.contextName,
    liveStepWrite: writeLiveStep,
  });
}

/** After a shared run that walked contexts: offers to commit their LUMP markers on the current branch. */
async function reviewSharedRun(
  request: RunRequest,
  run: Extract<RunLumpFromLumpNameSuccess, { skipped: false }>,
): Promise<RunResult> {
  const { lumpName, json } = request;
  const { projectRoot } = request.injections;
  const { contextNames } = run.result;
  const porcelain = await execAsync('git status --porcelain', { cwd: projectRoot });
  const porcelainLines = porcelain.success ? porcelain.data.stdout.split('\n').filter((line) => line.length > 0) : [];
  const review = await promptSharedRunReview({
    stdin: process.stdin,
    stdout: process.stdout,
    json,
    porcelainLines,
    contextResults: run.result.contextResults ?? [],
  });
  if (review.data !== 'commit') return success({ messages: [RUN_SUCCESS_MESSAGE], data: run });
  const committed = await commitSharedRunReview({
    cwd: projectRoot,
    lumpName,
    contextNames,
    contextResults: run.result.contextResults ?? [],
  });
  if (!committed.success) return failure({ messages: [committed.data.message], data: committed.data });
  return success({
    messages: [
      `Committed LUMP markers for: ${contextNames.join(', ')}`,
      'Contexts stay toDo until you push this branch. The next lumpcode run will pick them again.',
      RUN_SUCCESS_MESSAGE,
    ],
    data: run,
  });
}

/** Shared mode: runs the lump in the main checkout, then reviews the markers it walked. */
async function runShared(request: RunRequest): Promise<RunResult> {
  const { injections, lumpName, json, localConfig } = request;
  const { localConfigFolderPath } = injections;
  const jsConfig = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
  const discoveryResult = await resolveEffectiveDiscoveryBranch({
    discoveryBranchOpt: request.discoveryBranch,
    lumpName,
    localConfigFolderPath,
    localConfig,
    warnSharedDiscoveryBranchIgnored: true,
  });
  if (!discoveryResult.success) return commandFailure(discoveryResult.data);

  const lumpVerbose = jsConfig.success && !!applyLumpConfigDefaults({ jsConfig: jsConfig.data, resolved: localConfig }).verbose;
  const logger = createCliLogger({ verbose: request.cliVerbose || lumpVerbose, json });
  const abortController = new AbortController();
  const disposeAbortHandlers = installRunAbortHandlers({ abortController, logger });
  const ran = await runSharedLump({ request, logger, signal: abortController.signal }).finally(disposeAbortHandlers);

  if (!ran.success) return commandFailure(runLumpFromJsConfigFailureMessage(ran.data));
  if (ran.data.skipped) return success({ messages: [ran.data.reasonDetail], data: ran.data });
  if (ran.data.result.contextNames.length === 0) return success({ messages: [RUN_SUCCESS_MESSAGE], data: ran.data });
  return reviewSharedRun(request, ran.data);
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const typesResult = await writeAuthoringTypes({ projectRoot: injections.projectRoot, into: 'exclude' });
  const localConfig = await readProjectLocalConfig({ localConfigFolderPath: injections.localConfigFolderPath });
  if (!localConfig.success) return commandFailure(localConfig.data);
  const request: RunRequest = {
    injections,
    lumpName: input.arguments.lumpName,
    discoveryBranch: input.options.discoveryBranch?.trim() || undefined,
    contextName: input.options.contextName?.trim() || undefined,
    json: !!input.options.json,
    cliVerbose: !!input.options.verbose,
    localConfig: localConfig.data,
    typesWarning: typesResult.success ? undefined : `Editor types not written: ${typesResult.data}`,
  };
  return localConfig.data.mode === 'dedicated' ? runDedicated(request) : runShared(request);
};

export const command = {
  handlerMaker,
  name: 'run',
  description: 'Run a lump',
  inputSchema,
  defaultInjections: {
    projectRoot: process.cwd(),
    localConfigFolderPath,
    globalConfigFolderPath,
  },
} satisfies Command;
