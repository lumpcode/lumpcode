import { execFile } from 'node:child_process';
import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { expandPrimaryBranches } from '../expandPrimaryBranches';
import type { ProcessOwner } from '../fileQueue';
import { isGitRefGlob } from '../isGitRefGlob';
import { planIndependentLumpExecution } from '../planIndependentLumpExecution';
import { readOwnStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolvePrimaryBranches } from '../resolvePrimaryBranches';
import { runExecutor } from '../runExecutor';
import { spawnBranchDiscovery } from '../spawnBranchDiscovery';
import { validateLumpDiscoveryBranchAllowlist } from '../validateLumpDiscoveryBranchAllowlist';

export type RunIndependentLumpExecutionOutput =
  | { kind: 'executed'; lumpExecution: LumpExecution; result: LumpExecutionResult; notes: string[] }
  | { kind: 'nothingToDo'; message: string; notes: string[] }
  | { kind: 'disabled'; message: string };

export type RunIndependentLumpExecutionInput = {
  lumpName: string;
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  logger: Logger;
  /** `--discoveryBranch`: plan only that line. */
  discoveryBranch?: string;
  /** `--contextName`: the one context to run. */
  contextName?: string;
  /** Ctrl-C, SIGTERM, SIGHUP: the LumpExecution ends cancelled, its worktree removed. */
  signal?: AbortSignal;
  /** Live agent output (the terminal), besides the transcript file. */
  liveStepWrite?: (text: string) => void;
  verbose?: boolean;
  /** Branch discovery child: the CLI bundle and environment (tests). */
  entryScript?: string;
  env?: NodeJS.ProcessEnv;
};

function gitOk(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd }, (error, stdout) => resolve(error ? undefined : String(stdout)));
  });
}

/** Watched branches (`primaryBranches`, globs expanded) where `.lumpcode/lumps/<lump>` exists at `origin/<b>`. */
async function candidateBranches(input: {
  projectRoot: string;
  lumpName: string;
  localConfig: ResolvedProjectLocalConfig;
}): Promise<Success<string[]> | Failure<string>> {
  const expanded = await expandPrimaryBranches({ localConfig: input.localConfig, cwd: input.projectRoot });
  if (!expanded.success) return expanded;
  const branches: string[] = [];
  for (const branch of expanded.data) {
    const listed = await gitOk(input.projectRoot, ['ls-tree', '--name-only', `refs/remotes/origin/${branch}`, `.lumpcode/lumps/${input.lumpName}`]);
    if (listed?.trim()) branches.push(branch);
  }
  return success(branches);
}

type DiscoveryResult = {
  lines: DiscoveredLine[];
  errors: string[];
  skipped: Array<{ reason: string; message: string }>;
};

/** Refreshes the remote-tracking refs, then reads the project config from the origin primary branch. */
async function readOriginProjectConfig(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  lumpName: string;
  logger: Logger;
}): Promise<Success<ResolvedProjectLocalConfig> | Failure<string>> {
  const { projectRoot, globalConfigFolderPath, lumpName, logger } = input;
  const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return onDisk;
  const refreshed = await refreshRemoteTrackingRefs({
    projectRoot,
    gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait', projectName: onDisk.data.projectName, logger },
  });
  if (!refreshed.success) return failure(`Cannot read the remote state: ${refreshed.data}`);
  return readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
}

/** `--discoveryBranch` when allowed for this lump, else every candidate branch holding the lump at origin. */
async function resolveDiscoveryBranches(input: {
  projectRoot: string;
  lumpName: string;
  localConfig: ResolvedProjectLocalConfig;
  discoveryBranch: string | undefined;
}): Promise<Success<string[]> | Failure<string>> {
  const { projectRoot, lumpName, localConfig, discoveryBranch } = input;
  if (discoveryBranch !== undefined) {
    if (isGitRefGlob(discoveryBranch)) {
      return failure(`--discoveryBranch must be a concrete branch name, not a pattern (got "${discoveryBranch}")`);
    }
    const allowed = validateLumpDiscoveryBranchAllowlist({
      mode: localConfig.mode,
      lumpName,
      resolvedDiscoveryBranch: discoveryBranch,
      effectivePrimaryBranches: resolvePrimaryBranches(localConfig),
    });
    if (!allowed.success) return allowed;
    return success([discoveryBranch]);
  }
  const candidates = await candidateBranches({ projectRoot, lumpName, localConfig });
  if (!candidates.success) return candidates;
  if (candidates.data.length === 0) {
    return failure(`No lump named "${lumpName}" on any primary branch at origin (looked for .lumpcode/lumps/${lumpName}).`);
  }
  return candidates;
}

/** Runs branch discovery in a child for each branch (trigger `'run'`) and collects this lump's lines, errors and skips. */
async function discoverLumpLines(
  input: RunIndependentLumpExecutionInput & { branches: string[] },
): Promise<Success<DiscoveryResult> | Failure<string>> {
  const { lumpName, projectRoot, globalConfigFolderPath, logger, signal } = input;
  const result: DiscoveryResult = { lines: [], errors: [], skipped: [] };
  for (const branch of input.branches) {
    if (signal?.aborted) return failure('cancelled before planning');
    const discovered = await spawnBranchDiscovery({
      projectRoot,
      globalConfigFolderPath,
      logger,
      discovery: { branch, lumps: [{ lumpName, triggers: ['run'] }] },
      ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
      ...(signal ? { signal } : {}),
      ...(input.entryScript ? { entryScript: input.entryScript } : {}),
      ...(input.env ? { env: input.env } : {}),
    });
    if (!discovered.success) return failure(`Lump "${lumpName}" on ${branch}: ${discovered.data}`);
    if (!discovered.data.ok) {
      result.errors.push(`${branch}: ${discovered.data.stage} failed: ${discovered.data.error}`);
      continue;
    }
    for (const line of discovered.data.lines) {
      if (line.error !== undefined) result.errors.push(`Lump "${lumpName}" on ${branch}: ${line.error}`);
      else result.lines.push(line);
    }
    result.skipped.push(...(discovered.data.skipped ?? []).filter((entry) => entry.lumpName === lumpName));
  }
  return success(result);
}

/** Why discovery gave no line: discovery errors first, then a disabled lump (not a failure), then other skips. */
function explainNoLines(input: {
  lumpName: string;
  branches: string[];
  discovery: DiscoveryResult;
}): Success<{ kind: 'disabled'; message: string }> | Failure<string> {
  const { errors, skipped } = input.discovery;
  if (errors.length > 0) return failure(errors.join('\n'));
  const disabled = skipped.find((entry) => entry.reason === 'disabled');
  if (disabled) return success({ kind: 'disabled' as const, message: disabled.message });
  if (skipped.length > 0) return failure(skipped.map((entry) => entry.message).join('\n'));
  return failure(`Lump "${input.lumpName}" gave no line on ${input.branches.join(', ')}.`);
}

/**
 * `lumpcode run` in dedicated mode, independent of the worker, and `setup`'s first
 * run. Without the context reservation lock: refreshes the remote-tracking refs, then runs
 * branch discovery in a child for each candidate discovery branch (trigger `'run'`), so this
 * process loads no user code. Then `planIndependentLumpExecution` (under the lock: orphan
 * recovery with `killExecutionLeftovers` of dead runs, exclusion, the branch cap, `enqueueClaimed`
 * under this process), and the lock released, it executes the LumpExecution itself as an
 * executor, operational lines on `logger`, the transcript live. Never writes a due item.
 */
export async function runIndependentLumpExecution(
  input: RunIndependentLumpExecutionInput,
): Promise<Success<RunIndependentLumpExecutionOutput> | Failure<string>> {
  const { lumpName, projectRoot, globalConfigFolderPath, logger, signal } = input;

  const configResult = await readOriginProjectConfig({ projectRoot, globalConfigFolderPath, lumpName, logger });
  if (!configResult.success) return configResult;
  const localConfig = configResult.data;

  const branches = await resolveDiscoveryBranches({ projectRoot, lumpName, localConfig, discoveryBranch: input.discoveryBranch });
  if (!branches.success) return branches;

  const discovery = await discoverLumpLines({ ...input, branches: branches.data });
  if (!discovery.success) return discovery;
  for (const error of discovery.data.errors) logger.warn(error);
  if (discovery.data.lines.length === 0) {
    return explainNoLines({ lumpName, branches: branches.data, discovery: discovery.data });
  }

  const owner: ProcessOwner = { pid: process.pid, startId: await readOwnStartId() };
  const planned = await planIndependentLumpExecution({
    projectRoot,
    globalConfigFolderPath,
    projectName: localConfig.projectName,
    lumpName,
    lines: discovery.data.lines,
    owner,
    logger,
    ...(input.discoveryBranch !== undefined ? { discoveryBranch: input.discoveryBranch } : {}),
    ...(input.contextName !== undefined ? { contextName: input.contextName } : {}),
  });
  if (!planned.success) return planned;
  for (const note of planned.data.notes) logger.warn(note);
  if (planned.data.kind === 'nothingToDo') return success(planned.data);

  const ran = await runExecutor({
    lumpExecutionId: planned.data.lumpExecution.id,
    claim: false,
    globalConfigFolderPath,
    projectRoot,
    logger,
    ...(signal ? { signal } : {}),
    ...(input.liveStepWrite ? { liveStepWrite: input.liveStepWrite } : {}),
    ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
  });
  if (!ran.success) return ran;
  return success({ kind: 'executed' as const, ...ran.data, notes: planned.data.notes });
}

/** The injected runner `run` and `setup` call (unit tests replace it). */
export type RunIndependentLumpExecutionFn = typeof runIndependentLumpExecution;
