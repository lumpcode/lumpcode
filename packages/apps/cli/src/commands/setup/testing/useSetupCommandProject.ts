import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@lumpcode/core';
import { afterEach, beforeEach, type Mock, type MockInstance, vi } from 'vitest';

import { killWorkerFixtures } from '../../../testing/workerProcessFixture';
import { createTempTestDirs, initBareRemoteAndCheckout, removeTempTestDirs } from '../../../utils';
import * as installRunAbortHandlersModule from '../../../utils/installRunAbortHandlers';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import type { RunIndependentLumpExecutionFn } from '../../../utils/runIndependentLumpExecution';
import * as runLumpFromLumpNameModule from '../../../utils/runLumpFromLumpName';

type SetupContext = { name: string; variables: Record<string, string> };
type PlanResult = Awaited<ReturnType<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>>;
type RunResult = Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>;

export type SetupCommandProject = {
  projectRoot: () => string;
  remoteDir: () => string;
  globalConfigFolderPath: () => string;
  /** `<projectRoot>/.setup-bins`, the only extra dir on PATH (with node and git). */
  binDir: () => string;
  planSpy: () => MockInstance<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>;
  runSpy: () => MockInstance<typeof runLumpFromLumpNameModule.runLumpFromLumpName>;
  execAsyncSpy: () => MockInstance<typeof core.execAsync>;
  /** A fresh `pushedFirstRun(context.name)` per test, for `runIndependentLumpExecution`. */
  independentRunner: () => Mock<RunIndependentLumpExecutionFn>;
};

type FixtureState = { [K in keyof SetupCommandProject]: ReturnType<SetupCommandProject[K]> };

const README_CONTEXT: SetupContext = { name: 'README', variables: { FILE: 'README.md' } };
const SKIPPED_COMMANDS = [/npx\s+skills\s+add/, /npm\s+install\s.*@lumpcode\//];

/** Writes an executable no-op `<name>` (`<name>.cmd` on Windows) into `binDir`. */
export async function writeFakeBin(binDir: string, name: string): Promise<void> {
  await fs.mkdir(binDir, { recursive: true });
  if (process.platform === 'win32') {
    await fs.writeFile(path.join(binDir, `${name}.cmd`), '@echo off\r\nexit /b 0\r\n');
    return;
  }
  await fs.writeFile(path.join(binDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

/** The `planLumpFromJsConfig` success for `myFirstLump` on `main` with these contexts. */
export function planOk(projectRoot: string, contexts: SetupContext[]): PlanResult {
  return core.success({
    lumpName: 'myFirstLump',
    valid: true,
    disabled: false,
    discoveryBranch: 'main',
    baseBranch: 'main',
    executionWorkspacePath: projectRoot,
    mode: 'shared',
    contexts,
    todoContextNames: contexts.map((context) => context.name),
  });
}

/** A `RunIndependentLumpExecutionFn` mock resolving a pushed `myFirstLump` run of one context. */
export function pushedFirstRun(contextName = README_CONTEXT.name): Mock<RunIndependentLumpExecutionFn> {
  return vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(
    core.success({
      kind: 'executed' as const,
      lumpExecution: {
        version: 1 as const,
        id: `le-${contextName.toLowerCase()}`.padEnd(19, '0'),
        createdAt: '2026-12-15T00:00:00.000Z',
        trigger: 'run' as const,
        lumpName: 'myFirstLump',
        discoveryBranch: 'main',
        plannedSha: 'abc',
        baseBranch: 'main',
        contextNames: [contextName],
        contexts: [{ name: contextName, variables: {} }],
        branchSuffix: contextName,
      },
      result: { status: 'pushed' as const, finishedAt: '2026-12-15T00:01:00.000Z', branch: `lump/myFirstLump/${contextName}` },
      notes: [],
    }),
  );
}

function isolatedPath(binDir: string): string {
  const dirs = [binDir, path.dirname(process.execPath)];
  try {
    const git = execSync(process.platform === 'win32' ? 'where git' : 'command -v git', { encoding: 'utf-8' })
      .split(/\r?\n/)[0]
      ?.trim();
    if (git) dirs.push(path.dirname(git));
  } catch {
    // keep node + bin dir
  }
  return dirs.join(path.delimiter);
}

async function setUpProject(input: {
  prefix: string;
  context: SetupContext;
  files: Record<string, string>;
}): Promise<FixtureState> {
  const { projectRoot, remoteDir } = await createTempTestDirs({
    prefix: input.prefix,
    global: false,
    mkdirLocalConfig: false,
  });
  initBareRemoteAndCheckout({ projectRoot, remoteDir });
  for (const [relativePath, content] of Object.entries(input.files)) {
    await fs.mkdir(path.dirname(path.join(projectRoot, relativePath)), { recursive: true });
    await fs.writeFile(path.join(projectRoot, relativePath), content);
  }
  const binDir = path.join(projectRoot, '.setup-bins');
  await writeFakeBin(binDir, 'grok');
  process.env.PATH = isolatedPath(binDir);

  const { name } = input.context;
  const planSpy = vi
    .spyOn(planLumpFromJsConfigModule, 'planLumpFromJsConfig')
    .mockResolvedValue(planOk(projectRoot, [input.context]));
  const runSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
    core.success({ skipped: false, result: { branchName: `lump/myFirstLump/${name}`, contextNames: [name] } }) as RunResult,
  );
  const globalConfigFolderPath = await fs.mkdtemp(path.join(path.dirname(projectRoot), `${input.prefix}global-`));
  vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers').mockReturnValue(() => {});
  const actualExecAsync = core.execAsync;
  const execAsyncSpy = vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
    if (SKIPPED_COMMANDS.some((pattern) => pattern.test(String(cmd)))) return core.success({ stdout: '', stderr: '' });
    return actualExecAsync(cmd, opts);
  });
  return {
    projectRoot,
    remoteDir,
    globalConfigFolderPath,
    binDir,
    planSpy,
    runSpy,
    execAsyncSpy,
    independentRunner: pushedFirstRun(name),
  };
}

/**
 * Call inside a `describe`. Each test gets a temp project with a bare remote and the given seed files,
 * a fake `grok` bin on an isolated PATH (bin dir, node, git), the plan/run/abort-handler spies,
 * a sibling global config folder, and `execAsync` stubbed for `npx skills add` and `npm install @lumpcode/…`.
 * All of it is undone after the test. Hooks registered after this call can read the getters;
 * their `afterEach` runs before this cleanup.
 */
export function useSetupCommandProject(input: {
  /** e.g. 'lump-setup-'. The global folder uses `${prefix}global-`. */
  prefix: string;
  /** The single planned/run context. Default `{ name: 'README', variables: { FILE: 'README.md' } }`. */
  context?: SetupContext;
  /** Relative path → content written after checkout. Default `{ 'README.md': '# hi\n' }`. */
  files?: Record<string, string>;
}): SetupCommandProject {
  const originalPath = process.env.PATH;
  let state: FixtureState | undefined;
  beforeEach(async () => {
    state = await setUpProject({
      prefix: input.prefix,
      context: input.context ?? README_CONTEXT,
      files: input.files ?? { 'README.md': '# hi\n' },
    });
  });
  afterEach(async () => {
    process.env.PATH = originalPath;
    vi.restoreAllMocks();
    if (!state) return;
    const { globalConfigFolderPath, projectRoot, remoteDir } = state;
    state = undefined;
    await killWorkerFixtures(globalConfigFolderPath);
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    await removeTempTestDirs({ projectRoot, remoteDir });
  });
  function getter<K extends keyof FixtureState>(key: K): () => FixtureState[K] {
    return () => {
      if (!state) throw new Error(`useSetupCommandProject('${input.prefix}'): read outside a test`);
      return state[key];
    };
  }
  return {
    projectRoot: getter('projectRoot'),
    remoteDir: getter('remoteDir'),
    globalConfigFolderPath: getter('globalConfigFolderPath'),
    binDir: getter('binDir'),
    planSpy: getter('planSpy'),
    runSpy: getter('runSpy'),
    execAsyncSpy: getter('execAsyncSpy'),
    independentRunner: getter('independentRunner'),
  };
}
