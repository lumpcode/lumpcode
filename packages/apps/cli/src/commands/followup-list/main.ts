import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, createCliLogger, getProjectName } from '../../utils';
import { type FollowupRecord, openFollowupRegistry } from '../../utils/followupRegistry';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    lump: z.string().optional().describe('Keep the followups of this lump'),
    context: z.string().optional().describe('Keep the followups with a context of this name'),
  }),
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type ListedFollowup = {
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  workBranch: string;
  pushed: boolean;
  /** Present only when `pushed` is true. */
  branch?: string;
  contexts: Array<{ name: string; pushed: boolean }>;
  hostLive: boolean;
  dormant: boolean;
  closing: boolean;
  startedAt: string;
  workspacePath: string;
};

export type Output = {
  messages: string[];
  data?: ListedFollowup[];
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
}

const COLUMNS = ['ID', 'LUMP', 'CONTEXTS', 'BRANCH', 'HOST', 'STARTED'] as const;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm` in local time. */
function localMinute(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function hostLabel(f: ListedFollowup): string {
  if (f.closing) return 'closing';
  if (f.hostLive) return 'live';
  return f.dormant ? 'dormant' : 'dead';
}

/** The `followup-list` table: a header, then one row per followup, columns padded to their widest cell. */
export function formatFollowupTable(followups: ListedFollowup[]): string[] {
  const rows = followups.map((f) => [
    f.id,
    f.lumpName,
    f.contexts.map((c) => c.name).join(','),
    f.branch ?? '—',
    hostLabel(f),
    localMinute(f.startedAt),
  ]);
  const table = [[...COLUMNS], ...rows];
  const widths = COLUMNS.map((_, i) => Math.max(...table.map((row) => row[i]!.length)));
  return table.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join('  '));
}

async function toListed(record: FollowupRecord): Promise<ListedFollowup> {
  return {
    id: record.id,
    lumpName: record.lumpName,
    discoveryBranch: record.discoveryBranch,
    baseBranch: record.baseBranch,
    workBranch: record.workBranch,
    pushed: record.pushed,
    ...(record.pushed ? { branch: record.workBranch } : {}),
    contexts: record.contexts.map((entry) => ({ name: entry.context.name, pushed: entry.pushed })),
    hostLive: record.owner !== undefined && (await isOwnerProcessLive(record.owner)),
    dormant: record.dormant !== undefined,
    closing: record.closeRequest !== undefined,
    startedAt: record.startedAt,
    workspacePath: record.workspacePath,
  };
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);
  const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
  if (!nameResult.success) return commandFailure(nameResult.data);

  const { lump, context } = input.options;
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json });
  const records = (await openFollowupRegistry({ globalConfigFolderPath, projectName: nameResult.data, logger }).list())
    .filter((record) => lump === undefined || record.lumpName === lump)
    .filter((record) => context === undefined || record.contexts.some((entry) => entry.context.name === context));
  const followups = await Promise.all(records.map(toListed));
  followups.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));

  return success({ messages: followups.length === 0 ? ['No followups.'] : formatFollowupTable(followups), data: followups });
};

export const command = {
  handlerMaker,
  name: 'followup-list',
  description:
    'List this project\'s registered followups: id, lump, contexts, branch, host state (live, dormant, dead or closing) and start time. Pass --lump or --context to filter; --json gives each followup\'s branches and workspace.',
  inputSchema,
} satisfies Command;
