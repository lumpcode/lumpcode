import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { workerDirPath } from '../utils/workerPaths';

/** `~/.lumpcode/workers/<project>/followups/`, spelled out so tests do not depend on the code under test. */
export function followupsDirForTest(input: { globalConfigFolderPath: string; projectName: string }): string {
  return path.join(workerDirPath(input), 'followups');
}

/**
 * Writes `followups/<id>.json` with the fields `followupWorktree` reads (`id`, `workBranch`,
 * `workspacePath`) plus a dead host owner, as a handed-over run leaves it. Returns its path.
 */
export async function writeFollowupRecord(input: {
  globalConfigFolderPath: string;
  projectName: string;
  id: string;
  workBranch: string;
  workspacePath: string;
  pushed?: boolean;
  lumpName?: string;
}): Promise<string> {
  const dir = followupsDirForTest(input);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${input.id}.json`);
  const record = {
    version: 1,
    id: input.id,
    lumpName: input.lumpName ?? 'l',
    discoveryBranch: 'main',
    baseBranch: 'main',
    workBranch: input.workBranch,
    pushed: input.pushed ?? true,
    workspacePath: input.workspacePath,
    lumpVariables: {},
    contexts: [],
    startedAt: new Date().toISOString(),
    owner: { pid: 999_999, startId: 'dead' },
  };
  await fs.writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return filePath;
}

/** Removes `followups/<id>.json`, as followup close does last. */
export async function removeFollowupRecord(input: { globalConfigFolderPath: string; projectName: string; id: string }): Promise<void> {
  await fs.rm(path.join(followupsDirForTest(input), `${input.id}.json`), { force: true });
}

/** A process owner that never was live: a pid past `pid_max`, unique per `n` so each "crash" is a new owner. */
export function deadOwnerForTest(n = 0): { pid: number; startId: string } {
  return { pid: 999_999_000 + n, startId: `dead-${n}` };
}

/**
 * A complete `version: 1` followup record as `followupRegistry` stores it (the full shape of the
 * `followup-host` ticket), with a dead owner. `overrides` replace top-level fields.
 */
export function followupRecordForTest(input: {
  id: string;
  workspacePath: string;
  lumpName?: string;
  workBranch?: string;
  pushed?: boolean;
  contextNames?: string[];
  overrides?: Record<string, unknown>;
}): Record<string, unknown> {
  const lumpName = input.lumpName ?? 'l';
  const pushed = input.pushed ?? true;
  return {
    version: 1,
    id: input.id,
    lumpName,
    discoveryBranch: 'main',
    baseBranch: 'main',
    workBranch: input.workBranch ?? `lump/${lumpName}/a`,
    pushed,
    workspacePath: input.workspacePath,
    lumpVariables: {},
    contexts: (input.contextNames ?? ['a']).map((name) => ({
      context: { name, variables: {} },
      result: { message: `did ${name}` },
      pushed,
    })),
    startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    once: {},
    state: {},
    owner: deadOwnerForTest(),
    calls: [],
    ...input.overrides,
  };
}
