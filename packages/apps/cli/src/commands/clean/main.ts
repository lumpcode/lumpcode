import * as os from 'node:os';
import * as path from 'node:path';

import {
  commitMessageIncludesMarker,
  execAsync,
  failure,
  GIT_LOG_HASH_BODY_FORMAT,
  parseGitLogHashBodyRecords,
  shellSingleQuote,
  success,
} from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import type { WorktreeLockReason } from '../../types/LumpExecution';
import { commandFailure } from '../../utils/commandFailure';
import { createCliLogger } from '../../utils/createCliLogger';
import { executionWorktreePath, listExecutionWorktrees } from '../../utils/executionWorktree';
import { listProtectedFollowupWorktrees, normalizeWorktreePath, protectingFollowupId } from '../../utils/followupWorktree';
import { getGitCommitMessage } from '../../utils/getGitCommitMessage';
import { getValidatedProjectName } from '../../utils/getValidatedProjectName';
import { isNonLumpRemoteTrackingRef } from '../../utils/isReachableFromNonLumpRemoteHead';
import { listRemoteHeadBranches } from '../../utils/listRemoteHeadBranches';
import { localConfigFolderPath } from '../../utils/localConfigFolderPath';
import { lumpBranchGlob } from '../../utils/lumpBranchGlob';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../../utils/refreshRemoteTrackingRefs';
import { resolveBranchPrefixForProject } from '../../utils/resolveBranchPrefix';
import { deletedBranchNames, deleteRefs, type DiscoveredRefs, formatDeleteFailure, isDeleteFailure } from './deleteRefs';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    lumpName: z.string().optional().describe('Scope cleanup to a single lump'),
    contextName: z.string().optional().describe('Scope cleanup to a single context (requires lumpName)'),
  }),
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: { deletedBranches: string[] };
};

export interface Injections {
  projectRoot: string;
  globalConfigFolderPath?: string;
}

function parseLocalRefs(stdout: string): string[] {
  return stdout.trim().split('\n').filter(Boolean).map((s) => s.trim());
}

async function discoverLocalBranches(projectRoot: string, branchPattern: string): Promise<string[]> {
  const result = await execAsync(
    `git branch --list ${shellSingleQuote(branchPattern)} --format=${shellSingleQuote('%(refname:short)')}`,
    { cwd: projectRoot },
  );
  if (!result.success) return [];
  return parseLocalRefs(result.data.stdout);
}

async function discoverByGlob(projectRoot: string, branchPattern: string, branchPrefix: string): Promise<DiscoveredRefs> {
  const [remoteListed, localBranches] = await Promise.all([
    listRemoteHeadBranches({
      cwd: projectRoot,
      branchGlob: branchPattern,
      postFilterBranchShortName: (shortName) => shortName.startsWith(branchPrefix),
    }),
    discoverLocalBranches(projectRoot, branchPattern),
  ]);
  return {
    remoteBranches: remoteListed.success ? remoteListed.data : [],
    localBranches,
  };
}

/** `<branchPrefix><lumpName>/` from `lumpBranchGlob`, so `<branchPrefix>other` is not a candidate. */
function lumpNameBranchPrefix(lumpName: string, branchPrefix: string): string {
  const glob = lumpBranchGlob({ lumpName, branchPrefix });
  return glob.endsWith('*') ? glob.slice(0, -1) : glob;
}

async function discoverByContext(input: {
  projectRoot: string;
  lumpName: string;
  contextName: string;
  branchPrefix: string;
}): Promise<DiscoveredRefs> {
  const { projectRoot, lumpName, contextName } = input;
  const commitMessage = getGitCommitMessage({ contextName, lumpName });
  const branchPrefix = lumpNameBranchPrefix(lumpName, input.branchPrefix);

  const logResult = await execAsync(
    `git log --remotes=origin --branches -F --grep=${shellSingleQuote(commitMessage)} --format=${shellSingleQuote(GIT_LOG_HASH_BODY_FORMAT)}`,
    { cwd: projectRoot },
  );
  if (!logResult.success) {
    return { remoteBranches: [], localBranches: [] };
  }

  const matchingHashes = parseGitLogHashBodyRecords(logResult.data.stdout)
    .filter((entry) => commitMessageIncludesMarker(entry.message, commitMessage))
    .map((entry) => entry.hash);

  const remoteBranchSet = new Set<string>();
  const localBranchSet = new Set<string>();

  for (const hash of matchingHashes) {
    const [remoteResult, localResult] = await Promise.all([
      execAsync(`git branch -r --contains ${hash} --format=${shellSingleQuote('%(refname:short)')}`, { cwd: projectRoot }),
      execAsync(`git branch --contains ${hash} --format=${shellSingleQuote('%(refname:short)')}`, { cwd: projectRoot }),
    ]);
    const remoteRefs = remoteResult.success ? parseLocalRefs(remoteResult.data.stdout) : [];
    const mergedIntoBaseBranch = remoteRefs.some((ref) => isNonLumpRemoteTrackingRef(ref, input.branchPrefix));
    if (mergedIntoBaseBranch) continue;

    for (const b of remoteRefs) {
      if (b.startsWith(`origin/${branchPrefix}`)) {
        remoteBranchSet.add(b.slice('origin/'.length));
      }
    }
    if (localResult.success) {
      for (const b of parseLocalRefs(localResult.data.stdout)) {
        if (b.startsWith(branchPrefix)) {
          localBranchSet.add(b);
        }
      }
    }
  }

  return {
    remoteBranches: [...remoteBranchSet],
    localBranches: [...localBranchSet],
  };
}

type LiveWorktree = { path: string; branch?: string; owner: WorktreeLockReason };

/** The worktrees locked by a live executor (worker or dedicated `lumpcode run`), paths normalized. */
async function liveExecutionWorktrees(projectRoot: string): Promise<LiveWorktree[]> {
  const listed = await listExecutionWorktrees({ projectRoot });
  const live: LiveWorktree[] = [];
  for (const { path: worktreePath, branch, owner } of listed.success ? listed.data : []) {
    if (owner && (await isOwnerProcessLive(owner))) live.push({ path: await normalizeWorktreePath(worktreePath), ...(branch ? { branch } : {}), owner });
  }
  return live;
}

/**
 * Drops the branches a followup record holds (branch or worktree path) until `lumpcode
 * followup-close <id>`, and those whose worktree a live executor holds until it ends: their
 * worktree, local and remote branch stay. Returns one message per skipped branch.
 */
async function withoutHeldBranches(input: {
  projectRoot: string;
  refs: DiscoveredRefs;
  globalConfigFolderPath: string;
  projectName: string;
}): Promise<{ refs: DiscoveredRefs; messages: string[] }> {
  const { projectRoot, refs } = input;
  const protectedSet = await listProtectedFollowupWorktrees(input);
  const liveWorktrees = await liveExecutionWorktrees(projectRoot);
  const held = new Set<string>();
  const messages: string[] = [];
  for (const branch of new Set([...refs.remoteBranches, ...refs.localBranches])) {
    let worktreePath: string | undefined;
    try {
      worktreePath = executionWorktreePath({ projectRoot, branch });
    } catch {
      worktreePath = undefined;
    }
    const followupId = await protectingFollowupId({ protectedSet, branch, ...(worktreePath ? { worktreePath } : {}) });
    const normalizedPath = worktreePath ? await normalizeWorktreePath(worktreePath) : undefined;
    const running = liveWorktrees.find((worktree) => worktree.branch === branch || worktree.path === normalizedPath);
    if (followupId !== undefined) {
      messages.push(`Skipped "${branch}": followup ${followupId} still holds it; run \`lumpcode followup-close ${followupId}\` to close it`);
    } else if (running !== undefined) {
      const { lumpExecutionId, pid } = running.owner;
      messages.push(`Skipped "${branch}": LumpExecution ${lumpExecutionId} (pid ${pid}) is running in it; wait for it or run \`lumpcode cancel ${lumpExecutionId}\``);
    } else {
      continue;
    }
    held.add(branch);
  }
  const keep = (branch: string) => !held.has(branch);
  return { refs: { remoteBranches: refs.remoteBranches.filter(keep), localBranches: refs.localBranches.filter(keep) }, messages };
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot } = injections;
  const { lumpName, contextName } = input.options;

  const localConfigDir = localConfigFolderPath({ projectRoot });
  const nameResult = await getValidatedProjectName({ projectRoot, localConfigFolderPath: localConfigDir });
  if (!nameResult.success) return commandFailure(nameResult.data);

  if (contextName && !lumpName) {
    return failure({ messages: ['--contextName requires --lumpName to be set'] });
  }

  const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath: localConfigDir });
  if (!localConfigResult.success) return commandFailure(localConfigResult.data);

  const executionWorkspacePath = path.resolve(projectRoot);
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json, prefix: '[lumpcode clean]' });
  const gitLock = {
    globalConfigFolderPath: injections.globalConfigFolderPath ?? path.join(os.homedir(), '.lumpcode'),
    gitCwd: executionWorkspacePath,
    lumpName: 'clean',
    lockMode: 'wait' as const,
    projectName: nameResult.data,
    logger,
  };
  const refreshed = await refreshRemoteTrackingRefs({ projectRoot: executionWorkspacePath, gitLock });
  if (!refreshed.success) return commandFailure(`cannot read the remote state, nothing deleted: ${refreshed.data}`);

  const branchPrefix = await resolveBranchPrefixForProject({ projectRoot: executionWorkspacePath });
  const discovered = contextName && lumpName
    ? await discoverByContext({ projectRoot: executionWorkspacePath, lumpName, contextName, branchPrefix })
    : await discoverByGlob(executionWorkspacePath, lumpBranchGlob({ lumpName, branchPrefix }), branchPrefix);

  const { refs, messages: skipped } = await withoutHeldBranches({
    projectRoot: executionWorkspacePath,
    refs: discovered,
    globalConfigFolderPath: gitLock.globalConfigFolderPath,
    projectName: nameResult.data,
  });
  const deleteResults = await deleteRefs({ executionWorkspacePath, refs, branchPrefix });
  const deletedBranches = deletedBranchNames(refs, deleteResults);
  const failures = deleteResults.filter(isDeleteFailure);

  if (failures.length > 0) {
    const failedBranchCount = new Set(failures.map((result) => result.branch)).size;
    return failure({
      messages: [
        ...failures.map(formatDeleteFailure),
        `Cleaned ${deletedBranches.length} branch(es); ${failedBranchCount} could not be deleted.`,
        ...skipped,
      ],
      data: { deletedBranches },
    });
  }

  return success({
    messages: [`Cleaned ${deletedBranches.length} branch(es)`, ...skipped],
    data: { deletedBranches },
  });
};

export const command = {
  handlerMaker,
  name: 'clean',
  description: 'Delete locally and on the remote all branches created by lump',
  inputSchema,
} satisfies Command;
