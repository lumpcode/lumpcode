import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import { executionWorktreePath } from '../utils/executionWorktree';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from './executorProject';
import { followupRecordForTest, followupsDirForTest } from './followupRecordFixtures';

export type FollowupHostOutcomeForTest = 'closed' | 'busy' | 'absent' | 'dormant' | 'stopped' | 'failed';
export type FollowupCloseReasonForTest = 'merged' | 'branchDeleted' | 'closed';
type Worker = { globalConfigFolderPath: string; projectName: string };

/**
 * The API the `followup-host` impl stage adds in `utils/followupHost/main.ts`, as the tests pin
 * it. Replaced by static imports once the module exists.
 */
export type FollowupHostModuleForTest = {
  runFollowupHost: (input: Worker & {
    followupId: string;
    projectRoot: string;
    detached?: boolean;
    logger?: Logger;
    /** Where SIGTERM / SIGINT / SIGHUP / SIGUSR1 arrive. Default: `process`. */
    signals?: Pick<NodeJS.Process, 'on' | 'off'>;
    /** Default `FOLLOWUP_INIT_TIMEOUT_MS` (5 min). */
    followupInitTimeoutMs?: number;
    /** Default `FOLLOWUP_CLOSE_POLL_INTERVAL_MS` (5 s). */
    closePollIntervalMs?: number;
  }) => Promise<FollowupHostOutcomeForTest>;
  requestFollowupClose: (input: Worker & { id: string; reason: FollowupCloseReasonForTest; logger?: Logger }) => Promise<unknown>;
  forceCloseFollowup: (input: Worker & { projectRoot: string; id: string; reason?: FollowupCloseReasonForTest; logger?: Logger }) => Promise<unknown>;
  superviseFollowups: (input: Worker & {
    projectRoot: string;
    logger: Logger;
    now?: Date;
    /** Default: the detached `followup-host` internal entry. */
    spawnFollowupHost?: (input: { followupId: string }) => unknown;
  }) => Promise<unknown>;
  sweepClosedFollowups: (input: Worker & {
    projectRoot: string;
    logger: Logger;
    remoteHeads: ReadonlyMap<string, string>;
    lsRemoteStartedAt: number;
  }) => Promise<unknown>;
  spawnFollowupHost: (input: Worker & { followupId: string; projectRoot: string; verbose?: boolean; entryScript?: string }) => ChildProcess;
  handoverToFollowup: (input: Record<string, unknown> & {
    spawnFollowupHost?: (input: { followupId: string }) => unknown;
  }) => Promise<{ success: true; data: { handedOver: boolean } } | { success: false; data: string }>;
};

// followup-host: replace with a static `import * as followupHost from '../utils/followupHost'` in the impl stage.
export async function loadFollowupHostModule(): Promise<FollowupHostModuleForTest> {
  const modulePath = '../utils/followupHost';
  return (await import(/* @vite-ignore */ modulePath)) as FollowupHostModuleForTest;
}

/** A lump config with one context `a`, a no-op workflow, and `followup` (a method source, or none). */
export function followupLumpConfig(followupSource: string | undefined): string {
  return `export default {
  contexts: [{ name: 'a', variables: {} }],
  async workflow() {
    return { message: 'noop' };
  },
${followupSource ?? ''}
};
`;
}

/**
 * An executor project whose lump `fl` is on `origin/main`, plus a `files` folder the lump's
 * `followup` can write to (`marker(name)`), and helpers to write and read its followup record.
 * The record's work branch is `lump/fl/a` at `.lumpcode/worktrees/lump/fl/a`; with
 * `pushed: false` (default) the host recreates it from `origin/main`.
 */
export async function createFollowupHostProject(input: {
  prefix: string;
  followupSource?: string;
  localJson?: Record<string, unknown>;
}) {
  const project = await createExecutorProject({ prefix: input.prefix, ...(input.localJson ? { localJson: input.localJson } : {}) });
  const filesDir = path.join(path.dirname(project.projectRoot), `${path.basename(project.projectRoot)}-files`);
  await fs.mkdir(filesDir, { recursive: true });
  const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
  const workBranch = 'lump/fl/a';
  const workspacePath = executionWorktreePath({ projectRoot: project.projectRoot, branch: workBranch });
  const recordPath = (id: string) => path.join(followupsDirForTest(worker), `${id}.json`);

  return {
    ...project,
    worker,
    filesDir,
    workBranch,
    workspacePath,
    /** Absolute path of a file the lump's `followup` writes (embed with `JSON.stringify`). */
    marker: (name: string) => path.join(filesDir, name),
    hasMarker: async (name: string) => fs.access(path.join(filesDir, name)).then(() => true, () => false),
    async writeLumpWithFollowup(followupSource: string | undefined, lumpName = 'fl'): Promise<void> {
      await project.writeLump(lumpName, followupLumpConfig(followupSource));
    },
    async writeRecord(id: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
      const record = followupRecordForTest({ id, lumpName: 'fl', workBranch, workspacePath, pushed: false, overrides });
      await fs.mkdir(followupsDirForTest(worker), { recursive: true });
      await fs.writeFile(recordPath(id), `${JSON.stringify(record, null, 2)}\n`);
      return record;
    },
    async readRecord(id: string): Promise<Record<string, unknown> | undefined> {
      try {
        return JSON.parse(await fs.readFile(recordPath(id), 'utf8')) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    },
    async cleanup(): Promise<void> {
      await fs.rm(filesDir, { recursive: true, force: true });
      await project.cleanup();
    },
  };
}

export type FollowupHostProject = Awaited<ReturnType<typeof createFollowupHostProject>>;
