import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Agent, Context, ContextResult, Git, JsonValue, MaybePromise, Shell } from '@lumpcode/core';
import { vi } from 'vitest';

import { createSpyLogger, type SpyLogger } from '../../../testing/createSpyLogger';
import { followupRecordForTest } from '../../../testing/followupRecordFixtures';
import type { LumpJsConfig } from '../../../types/LumpJsConfig';
import { createTempTestDirs, removeTempTestDirs } from '../../createTempTestDirs';
import { execGit } from '../../execGit';
import type { FollowupRecord } from '../../followupRegistry';
import { openFollowupRegistry } from '../../followupRegistry';
import { initBareRemoteAndCheckout } from '../../initBareRemoteAndCheckout';
import { createFollowupInput } from '../main';

export const LUMP = 'fl';
export const WORK_BRANCH = 'lump/fl/a';
export const PROJECT = 'followup-input-test';
export const ID = 'le-input0001';

type CloseReason = 'merged' | 'branchDeleted' | 'closed';

/** `FollowupContext` as the tests use it (core's type lands with the impl stage). */
export type FollowupContextForTest = {
  context: Context;
  result: ContextResult['result'];
  pushed: boolean;
  agent: Agent;
};
type FollowupContext = FollowupContextForTest;

/** `FollowupInput` as the tests use it (core's type lands with the impl stage). */
export type FollowupInputForTest = {
  branch: { name: string; baseBranch: string; isClosed(): Promise<boolean> } | undefined;
  contexts: ReadonlyArray<FollowupContext> & { ofCommit(sha: string): Promise<FollowupContext | undefined> };
  lumpVariables: Record<string, unknown>;
  projectRoot: string;
  workspacePath: string;
  shell: Shell;
  log: (message: string) => void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  git: Git<FollowupContext>;
  once<T extends JsonValue>(fn: () => MaybePromise<T>, key?: string): Promise<T>;
  state: {
    get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
    set(key: string, value: JsonValue): Promise<void>;
    delete(key: string): Promise<void>;
  };
  close(): Promise<void>;
  onClose(handler: (input: { reason: CloseReason }) => MaybePromise<void>): void;
};

/**
 * A pushed run: bare `origin`, the main worktree on `main`, and the run's worktree on `lump/fl/a`
 * (pushed), plus a second clone to move `origin` behind the fixture's back. All under `os.tmpdir()`.
 */
export async function createFollowupInputFixture(prefix: string) {
  const dirs = await createTempTestDirs({ prefix });
  const { projectRoot, remoteDir, globalConfigFolderPath } = dirs;
  initBareRemoteAndCheckout({ projectRoot, remoteDir });
  const workspacePath = path.join(projectRoot, '.lumpcode', 'worktrees', ...WORK_BRANCH.split('/'));
  execGit(`worktree add -q -b ${WORK_BRANCH} ${workspacePath} main`, projectRoot);
  execGit(`push -q origin ${WORK_BRANCH}`, workspacePath);
  const otherClone = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}other-`));
  execGit(`clone -q ${remoteDir} .`, otherClone);
  execGit('config user.email t@t.t', otherClone);
  execGit('config user.name T', otherClone);
  const worker = { globalConfigFolderPath, projectName: PROJECT };
  const gitSpy = await createGitSpy(prefix);

  return {
    ...dirs,
    worker,
    workspacePath,
    otherClone,
    gitSpy,
    /** Writes the followup record (pushed by default, contexts `a` and `b`) and returns it. */
    async writeRecord(overrides: Record<string, unknown> = {}, contextNames = ['a', 'b']): Promise<FollowupRecord> {
      const record = followupRecordForTest({ id: ID, lumpName: LUMP, workBranch: WORK_BRANCH, workspacePath, contextNames, overrides });
      await openFollowupRegistry(worker).create(record as FollowupRecord);
      return record as FollowupRecord;
    },
    readRecord: () => openFollowupRegistry(worker).read(ID),
    /** Commits on `branch` in the other clone and pushes it; returns the pushed sha. */
    pushFromOther(branch: string, message: string, base = `origin/${branch}`): string {
      execGit('fetch -q origin', otherClone);
      execGit(`checkout -q -B ${branch} ${base}`, otherClone);
      execGit(`commit -q --allow-empty -m "${message}"`, otherClone);
      execGit(`push -q -f origin ${branch}`, otherClone);
      return execGit('rev-parse HEAD', otherClone);
    },
    deleteRemoteBranch(branch: string): void {
      execGit(`push -q origin --delete ${branch}`, otherClone);
    },
    commitInWorkspace(message: string): string {
      execGit(`commit -q --allow-empty -m "${message}"`, workspacePath);
      return execGit('rev-parse HEAD', workspacePath);
    },
    async cleanup(): Promise<void> {
      gitSpy.restore();
      await removeTempTestDirs(dirs);
      await fs.rm(otherClone, { recursive: true, force: true });
      await fs.rm(gitSpy.dir, { recursive: true, force: true });
    },
  };
}

export type FollowupInputFixture = Awaited<ReturnType<typeof createFollowupInputFixture>>;

/** Builds a `FollowupInput` from the record on disk, as one host launch does (call again for a relaunch). */
export async function buildFollowupInput(fixture: FollowupInputFixture, fields: {
  jsConfig?: Partial<LumpJsConfig>;
  logger?: SpyLogger;
  signal?: AbortSignal;
  liveStepWrite?: (chunk: string) => void;
} = {}) {
  const logger = fields.logger ?? createSpyLogger();
  const registry = openFollowupRegistry({ ...fixture.worker, logger });
  const record = await registry.read(ID);
  if (!record) throw new Error('write the record first');
  const scopeEnds: Array<() => unknown> = [];
  const scheduleClose = vi.fn<() => void>();
  const created = createFollowupInput({
    record,
    registry,
    projectRoot: fixture.projectRoot,
    ...fixture.worker,
    jsConfig: { contexts: [], workflow: async () => undefined, ...fields.jsConfig } as LumpJsConfig,
    logger,
    signal: fields.signal ?? new AbortController().signal,
    scopeEnds,
    scheduleClose,
    ...(fields.liveStepWrite ? { liveStepWrite: fields.liveStepWrite } : {}),
  });
  return { ...created, input: created.input as unknown as FollowupInputForTest, logger, scopeEnds, scheduleClose };
}

/**
 * A `git` shim first on `PATH` that logs each invocation's arguments (one line each) and runs
 * the real git, so tests count `ls-remote` / `fetch` calls without mocking.
 */
async function createGitSpy(prefix: string) {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}git-spy-`));
  const logFile = path.join(dir, 'calls.log');
  await fs.writeFile(path.join(dir, 'git'), `#!/bin/sh\necho "$*" >> "${logFile}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const previousPath = process.env.PATH;
  let active = false;
  return {
    dir,
    start(): void {
      if (!active) process.env.PATH = `${dir}${path.delimiter}${previousPath ?? ''}`;
      active = true;
    },
    restore(): void {
      if (active) process.env.PATH = previousPath;
      active = false;
    },
    async calls(subcommand: string): Promise<string[]> {
      const text = await fs.readFile(logFile, 'utf8').catch(() => '');
      return text.split('\n').filter((line) => line.split(' ').includes(subcommand));
    },
    async reset(): Promise<void> {
      await fs.rm(logFile, { force: true });
    },
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
