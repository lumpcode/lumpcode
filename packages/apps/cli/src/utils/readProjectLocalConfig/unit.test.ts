import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type * as z from 'zod';

import { expectFailure, expectSuccess } from '../../testing';
import type { LocalConfig, ProjectConfig } from '../../types';
import type { LocalJsonConfig } from '../../types/LocalJsonConfig';
import type { ProjectJsonConfig } from '../../types/ProjectJsonConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { runInternalEntry } from '../internalEntry';
import { noopLogger } from '../noopLogger';
import { projectJsonConfigSchema } from '../projectLocalConfigSchema';
import { LOCAL_CONFIG_FILE_NAME } from '../readLocalConfig';
import { PROJECT_JSON_FILE_NAME } from '../readProjectJson';
import { resolvePrimaryBranches } from '../resolvePrimaryBranches';
import { writeJsonFile } from '../writeJsonFile';
import type { resolvedProjectLocalConfigSchema } from './main';
import { readProjectLocalConfig, resetWorkspaceStrategyWarnings, WORKSPACE_STRATEGY_REMOVED_WARNING } from './main';

describe('readProjectLocalConfig (clean-local-project-json-config)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-project-local-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function writePair(project: unknown, local: unknown) {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: project });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: local });
  }

  it('M1: local wins shared primaryBranch', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'dev' },
      { mode: 'dedicated', primaryBranch: 'main' },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.primaryBranch).toBe('main');
  });

  it('M2: primary only on project', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'dev' }, { mode: 'shared' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.primaryBranch).toBe('dev');
    expect(result.data.mode).toBe('shared');
  });

  it('M3: primary only on local', async () => {
    await writePair({ projectName: 'demo' }, { mode: 'dedicated', primaryBranch: 'main' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.primaryBranch).toBe('main');
  });

  it('M4: primary missing on both fails naming both files', async () => {
    await writePair({ projectName: 'demo' }, { mode: 'shared' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(result);
    expect(result.data).toMatch(/project\.json/i);
    expect(result.data).toMatch(/local\.json/i);
    expect(result.data).toMatch(/primaryBranch|primaryBranches/i);
  });

  it('M5: no workspaceStrategy in the resolved config', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'shared' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data).not.toHaveProperty('workspaceStrategy');
  });

  it('M6: a local.json workspaceStrategy warns once (removed in 0.12.0, link to migrate-0-12) and is ignored', async () => {
    resetWorkspaceStrategyWarnings();
    await writePair(
      { projectName: 'demo', primaryBranch: 'main' },
      { mode: 'dedicated', workspaceStrategy: 'worktree' },
    );
    const warnings: string[] = [];
    const logger = { ...noopLogger, warn: (message: string) => warnings.push(message) };
    const first = await readProjectLocalConfig({ localConfigFolderPath: dir, logger });
    const second = await readProjectLocalConfig({ localConfigFolderPath: dir, logger });
    expect(first.success && second.success).toBe(true);
    if (!first.success) throw new Error('unreachable');
    expect(first.data).not.toHaveProperty('workspaceStrategy');
    expect(first.data.mode).toBe('dedicated');
    expect(warnings).toEqual([WORKSPACE_STRATEGY_REMOVED_WARNING]);
    expect(WORKSPACE_STRATEGY_REMOVED_WARNING).toContain('removed in 0.12.0');
    expect(WORKSPACE_STRATEGY_REMOVED_WARNING).toContain('https://www.lumpcode.com/docs/reference/migrate-0-12');
  });

  it('M6b: without a logger the warning goes to stderr, once', async () => {
    resetWorkspaceStrategyWarnings();
    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'shared', workspaceStrategy: 'checkout' });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await readProjectLocalConfig({ localConfigFolderPath: dir });
      await readProjectLocalConfig({ localConfigFolderPath: dir });
      const lines = stderr.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('workspaceStrategy'));
      expect(lines).toEqual([`Warning: ${WORKSPACE_STRATEGY_REMOVED_WARNING}\n`]);
    } finally {
      stderr.mockRestore();
    }
  });

  it('M6c: in a worker process (internal entry) the warning never reaches stderr, whose lines would land unprefixed in worker.log; a logger still gets it once', async () => {
    resetWorkspaceStrategyWarnings();
    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'dedicated', workspaceStrategy: 'worktree' });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      // What every worker process runs first (an unknown name stops right after).
      await runInternalEntry({ name: 'not-an-entry', readInput: async () => '{}', exit: () => undefined, writeError: () => undefined });
      // An executor or branch discovery child reads the config without a logger: nothing on stderr.
      await readProjectLocalConfig({ localConfigFolderPath: dir });
      expect(stderr.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('workspaceStrategy'))).toEqual([]);
      // The orchestrator reads it again with its worker.log logger: one prefixed warning.
      const warnings: string[] = [];
      const logger = { ...noopLogger, warn: (message: string) => warnings.push(message) };
      await readProjectLocalConfig({ localConfigFolderPath: dir, logger });
      await readProjectLocalConfig({ localConfigFolderPath: dir, logger });
      expect(warnings).toEqual([WORKSPACE_STRATEGY_REMOVED_WARNING]);
    } finally {
      resetWorkspaceStrategyWarnings();
      stderr.mockRestore();
    }
  });

  it('M7: local wins shared lump-default command', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', command: 'claude-code' },
      { mode: 'shared', command: 'copilot' },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.command).toBe('copilot');
  });

  it('M8: projectName always from project', async () => {
    await writePair({ projectName: 'from-project', primaryBranch: 'main' }, { mode: 'shared' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.projectName).toBe('from-project');
  });

  it('M9: local-only fields present from local', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main' },
      {
        mode: 'dedicated',
        disabled: true,
        maxParallelRun: 3,
      },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.mode).toBe('dedicated');
    expect(result.data.disabled).toBe(true);
    expect(result.data.maxParallelRun).toBe(3);
  });

  it('M9b: local-only logRetention is present after merge', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main' },
      { mode: 'dedicated', logRetention: { maxAgeDays: 7 } },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.logRetention).toEqual({ maxAgeDays: 7 });
  });

  it('M10: propagates underlying file Failure', async () => {
    await writePair({ projectName: 'x', mode: 'shared' }, { mode: 'shared', primaryBranch: 'main' });
    const badProject = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(badProject);
    expect(badProject.data).toContain('mode');

    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'shared', projectName: 'nope' });
    const badLocal = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(badLocal);
    expect(badLocal.data).toContain('projectName');
  });

  it('M11: deprecated projectBaseBranch only on project is merge-ok', async () => {
    await writePair({ projectName: 'demo', projectBaseBranch: 'legacy' }, { mode: 'shared' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(resolvePrimaryBranches(result.data)).toEqual(['legacy']);
  });

  it('M12: per-key local wins (singular local replaces; array from project omitted when local sets singular only)', async () => {
    await writePair(
      {
        projectName: 'demo',
        primaryBranches: ['dev', 'main'],
      },
      {
        mode: 'dedicated',
        primaryBranch: 'main',
      },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.primaryBranch).toBe('main');
    // Per-key merge (local wins): local sets singular primaryBranch, project's primaryBranches remains.
    expect(result.data.primaryBranches).toEqual(['dev', 'main']);
    // resolvePrimaryBranches: non-empty array wins over singular
    expect(resolvePrimaryBranches(result.data)).toEqual(['dev', 'main']);
  });
});

describe('readProjectLocalConfig refreshCommand (daemon-primary-branch-refresh-command M*)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-project-local-refresh-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function writePair(project: unknown, local: unknown) {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: project });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: local });
  }

  it('M13: local wins refreshCommand', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', refreshCommand: 'npm i' },
      { mode: 'dedicated', refreshCommand: 'npm ci' },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect((result.data as { refreshCommand?: string }).refreshCommand).toBe('npm ci');
  });

  it('M14: project-only refreshCommand', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', refreshCommand: 'npm i' },
      { mode: 'dedicated' },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect((result.data as { refreshCommand?: string }).refreshCommand).toBe('npm i');
  });

  it('M15: local-only refreshCommand', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main' },
      { mode: 'dedicated', refreshCommand: 'npm i' },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect((result.data as { refreshCommand?: string }).refreshCommand).toBe('npm i');
  });

  it('M16: empty refreshCommand on either file fails', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', refreshCommand: '' },
      { mode: 'dedicated' },
    );
    const fromProject = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expect(fromProject.success).toBe(false);

    await writePair(
      { projectName: 'demo', primaryBranch: 'main' },
      { mode: 'dedicated', refreshCommand: '' },
    );
    const fromLocal = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(fromLocal);
    expect(fromLocal.data).toMatch(/refreshCommand/i);
  });
});

describe('readProjectLocalConfig envFiles', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-project-local-envfiles-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function writePair(project: unknown, local: unknown) {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: project });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: local });
  }

  it('reads envFiles from project.json', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'main', envFiles: ['.env', '**/.env'] }, { mode: 'dedicated' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.envFiles).toEqual(['.env', '**/.env']);
  });

  it('local.json envFiles override project.json', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', envFiles: ['.env'] },
      { mode: 'dedicated', envFiles: ['.npmrc'] },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.envFiles).toEqual(['.npmrc']);
  });

  it('rejects an empty or non-string entry', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'main', envFiles: [''] }, { mode: 'dedicated' });
    const empty = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(empty);
    expect(empty.data).toMatch(/envFiles/);

    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'dedicated', envFiles: [3] });
    const notString = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expect(notString.success).toBe(false);
  });
});

describe('ResolvedProjectLocalConfig types (clean-local-project-json-config T*)', () => {
  it('T1: ResolvedProjectLocalConfig equals z.infer of resolved schema', () => {
    expectTypeOf<ResolvedProjectLocalConfig>().toEqualTypeOf<
      z.infer<typeof resolvedProjectLocalConfigSchema>
    >();
  });

  it('T2: ProjectJsonConfig / LocalJsonConfig Pick shared field types stay identical', () => {
    type SharedProject = Pick<ProjectJsonConfig, 'primaryBranch' | 'command'>;
    type SharedLocal = Pick<LocalJsonConfig, 'primaryBranch' | 'command'>;
    expectTypeOf<SharedProject>().toEqualTypeOf<SharedLocal>();

    type CapProject = ProjectJsonConfig['maximumNumberOfConcurrentBranches'];
    type CapLocal = LocalJsonConfig['maximumNumberOfConcurrentBranches'];
    expectTypeOf<CapProject>().toEqualTypeOf<CapLocal>();
  });

  it('T3: LocalConfig / ProjectConfig align with new file shapes', () => {
    expectTypeOf<LocalConfig>().toMatchTypeOf<LocalJsonConfig>();
    expectTypeOf<ProjectConfig>().toMatchTypeOf<Partial<ProjectJsonConfig>>();
  });
});

describe('readProjectLocalConfig — maxDiscoveryWorktrees and projectJsonSource', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-project-local-pool-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('accepts maxDiscoveryWorktrees in local.json and copies it to the resolved config', async () => {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: { projectName: 'demo', primaryBranch: 'main' } });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: { mode: 'dedicated', maxDiscoveryWorktrees: 2 } });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.maxDiscoveryWorktrees).toBe(2);
  });

  it('rejects maxDiscoveryWorktrees below 1', async () => {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: { projectName: 'demo', primaryBranch: 'main' } });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: { mode: 'dedicated', maxDiscoveryWorktrees: 0 } });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.data).toMatch(/maxDiscoveryWorktrees/);
  });

  it('rejects maxDiscoveryWorktrees in project.json (local only)', async () => {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: { projectName: 'demo', primaryBranch: 'main', maxDiscoveryWorktrees: 2 } });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: { mode: 'dedicated' } });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expect(result.success).toBe(false);
  });

  it("projectJsonSource 'originPrimary' reads the file committed on origin/<primary>", async () => {
    const { createExecutorProject } = await import('../../testing/executorProject');
    const { execGit } = await import('../execGit');
    const project = await createExecutorProject({ prefix: 'lump-project-local-origin-', projectJson: { refreshCommand: 'echo committed' } });
    try {
      execGit('switch -c feature', project.projectRoot);
      await writeJsonFile({
        filePath: path.join(project.localConfigFolderPath, PROJECT_JSON_FILE_NAME),
        data: { projectName: 'executor-test', refreshCommand: 'echo on-disk' },
      });
      const fromDisk = await readProjectLocalConfig({ localConfigFolderPath: project.localConfigFolderPath });
      const fromOrigin = await readProjectLocalConfig({
        localConfigFolderPath: project.localConfigFolderPath,
        projectJsonSource: 'originPrimary',
      });
      expect(fromDisk.success && fromDisk.data.refreshCommand).toBe('echo on-disk');
      expect(fromOrigin.success && fromOrigin.data.refreshCommand).toBe('echo committed');
      expect(fromOrigin.success && fromOrigin.data.mode).toBe('dedicated');
    } finally {
      await project.cleanup();
    }
  });
});

describe('readProjectLocalConfig branchPrefix (custom-branch-prefix)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-project-local-prefix-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function writePair(project: unknown, local: unknown) {
    await writeJsonFile({ filePath: path.join(dir, PROJECT_JSON_FILE_NAME), data: project });
    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: local });
  }

  const projectJson = (fields: Record<string, unknown>) =>
    projectJsonConfigSchema.safeParse({ projectName: 'demo', primaryBranch: 'main', ...fields });

  it.skip('carries a project.json branchPrefix (one or more segments) into the resolved config', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'main', branchPrefix: 'bots/auto/' }, { mode: 'dedicated' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectSuccess(result);
    expect(result.data.branchPrefix).toBe('bots/auto/');
  });

  it.skip.each(['auto', '../', './', 'a..b/', '.hidden/', 'foo.lock/', '-bad/', 'bad./', 'auto//', '/', 'a b/', 'a*/', '@{/', ''])(
    'rejects branchPrefix %j in project.json',
    (branchPrefix) => {
      const parsed = projectJson({ branchPrefix });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.some((issue) => issue.path.includes('branchPrefix'))).toBe(true);
    },
  );

  it.skip('rejects branchPrefix in local.json (project only)', async () => {
    await writePair({ projectName: 'demo', primaryBranch: 'main' }, { mode: 'dedicated', branchPrefix: 'auto/' });
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(result);
    expect(result.data).toMatch(/branchPrefix/);
  });

  it.skip.each<[string, Record<string, unknown>]>([
    ['main/', { primaryBranch: 'main' }],
    ['main/', { primaryBranch: 'dev', projectBaseBranch: 'main' }],
    ['auto/', { primaryBranch: 'auto/main' }],
    ['auto/', { primaryBranches: ['main', 'auto/*'] }],
    ['feature/bot/', { primaryBranches: ['main', 'feature/*'] }],
    ['feature/', { primaryBranches: ['main', 'feat*/bar'] }],
    ['auto/', { primaryBranches: ['*'] }],
  ])('rejects branchPrefix %j overlapping %j in project.json', (branchPrefix, primaries) => {
    const parsed = projectJson({ branchPrefix, ...primaries });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((issue) => issue.path.includes('branchPrefix'))).toBe(true);
  });

  it.skip('checks the default lump/ prefix when branchPrefix is omitted', () => {
    expect(projectJson({ primaryBranches: ['main', 'lump/*'] }).success).toBe(false);
    expect(projectJson({ primaryBranches: ['main', 'feature/*'] }).success).toBe(true);
  });

  it.skip('allows a sibling namespace under a shared first segment', () => {
    expect(projectJson({ branchPrefix: 'release/bot/', primaryBranches: ['main', 'release/v1/*'] }).success).toBe(true);
  });

  it.skip('rejects a project.json branchPrefix overlapping a local.json primaryBranches entry after merge', async () => {
    await writePair(
      { projectName: 'demo', primaryBranch: 'main', branchPrefix: 'feature/bot/' },
      { mode: 'dedicated', primaryBranches: ['main', 'feature/*'] },
    );
    const result = await readProjectLocalConfig({ localConfigFolderPath: dir });
    expectFailure(result);
    expect(result.data).toMatch(/branchPrefix/);

    await writeJsonFile({ filePath: path.join(dir, LOCAL_CONFIG_FILE_NAME), data: { mode: 'dedicated', primaryBranches: ['main', 'release/*'] } });
    expectSuccess(await readProjectLocalConfig({ localConfigFolderPath: dir }));
  });
});
