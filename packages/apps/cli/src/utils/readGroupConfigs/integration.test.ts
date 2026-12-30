import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { execGit } from '../execGit';
import { type BranchGroupsRead, readBranchGroups, resolveWatchedGroups } from './main';

describe('readBranchGroups and resolveWatchedGroups', () => {
  let project: OrchestratorProject;

  beforeEach(async () => {
    project = await createOrchestratorProject({ prefix: 'read-groups-' });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  async function read(branch: string): Promise<BranchGroupsRead> {
    execGit('fetch -q origin', project.projectRoot);
    const sha = execGit(`rev-parse origin/${branch}`, project.projectRoot);
    const result = await readBranchGroups({ projectRoot: project.projectRoot, branch, sha, logger: createSpyLogger() });
    if (!result.success) throw new Error(result.data);
    return result.data;
  }

  it('reads a group at origin/<b> with git show, without touching the main worktree', async () => {
    await project.group('nightly', { discoveryBranch: 'main', weights: { a: 3 }, cron: { expression: '0 2 * * *', timezone: 'Europe/Paris' } });
    const head = execGit('rev-parse HEAD', project.projectRoot);
    const groups = await read('main');
    expect(groups.groups).toEqual([
      {
        id: 'nightly',
        path: '.lumpcode/groups/nightly.json',
        config: { discoveryBranch: 'main', weights: { a: 3 }, cron: { expression: '0 2 * * *', timezone: 'Europe/Paris' }, disabled: false },
      },
    ]);
    // git show reads the commit: the checkout still holds its old commit and no group file.
    expect(execGit('rev-parse HEAD', project.projectRoot)).toBe(head);
    expect(execGit('status --porcelain', project.projectRoot)).toBe('');
  });

  it('reads yml files too', async () => {
    await project.group('hourly', { discoveryBranch: 'main', cron: '0 * * * *' }, 'main', 'yml');
    expect((await read('main')).groups.map((group) => [group.id, group.config.cron.expression])).toEqual([['hourly', '0 * * * *']]);
  });

  it('a copy whose discoveryBranch names another branch is inert', async () => {
    await project.group('nightly', { discoveryBranch: 'main' });
    // feature/x branches from main: it carries the copy, which names main.
    await project.push('feature/x', { 'x.txt': 'x' });
    const logger = createSpyLogger();
    execGit('fetch -q origin', project.projectRoot);
    const onFeature = await readBranchGroups({
      projectRoot: project.projectRoot,
      branch: 'feature/x',
      sha: execGit('rev-parse origin/feature/x', project.projectRoot),
      logger,
    });
    expect(onFeature.success && onFeature.data.groups).toEqual([]);
    expect(logger.verbose).toHaveBeenCalledWith(expect.stringContaining('inert copy'));
    const merged = resolveWatchedGroups([await read('main'), await read('feature/x')]);
    expect(merged.map((group) => [group.id, group.discoveryBranch, group.state])).toEqual([['nightly', 'main', 'ok']]);
  });

  it('the same id on two watched branches marks both duplicateId, and neither runs', async () => {
    await project.group('shared', { discoveryBranch: 'main' });
    await project.push('feature/x', { '.lumpcode/groups/shared.json': JSON.stringify({ discoveryBranch: 'feature/x' }) });
    const merged = resolveWatchedGroups([await read('main'), await read('feature/x')]);
    expect(merged.map((group) => [group.id, group.discoveryBranch, group.state])).toEqual([
      ['shared', 'feature/x', 'duplicateId'],
      ['shared', 'main', 'duplicateId'],
    ]);
    expect(merged[0]!.error).toContain('feature/x and main');
  });

  it('g.json and g.yml on one branch mark both duplicateId, and neither runs', async () => {
    await project.group('nightly', { discoveryBranch: 'main' });
    await project.group('nightly', { discoveryBranch: 'main', cron: '0 * * * *' }, 'main', 'yml');
    const merged = resolveWatchedGroups([await read('main')]);
    expect(merged.map((group) => [group.id, group.path, group.state])).toEqual([
      ['nightly', '.lumpcode/groups/nightly.json', 'duplicateId'],
      ['nightly', '.lumpcode/groups/nightly.yml', 'duplicateId'],
    ]);
    expect(merged[0]!.error).toContain('nightly.json and .lumpcode/groups/nightly.yml');
  });

  it('a disabled group is listed as disabled', async () => {
    await project.group('off', { discoveryBranch: 'main', disabled: true });
    expect(resolveWatchedGroups([await read('main')]).map((group) => group.state)).toEqual(['disabled']);
  });

  it('an invalid file is reported and skipped; the others still read', async () => {
    await project.push('main', {
      '.lumpcode/groups/broken.json': JSON.stringify({ discoveryBranch: 'main', weights: { a: 99 } }),
      '.lumpcode/groups/fine.json': JSON.stringify({ discoveryBranch: 'main' }),
      '.lumpcode/groups/notes.md': 'not a group',
    });
    const groups = await read('main');
    expect(groups.groups.map((group) => group.id)).toEqual(['fine']);
    expect(groups.invalid).toEqual([{ id: 'broken', path: '.lumpcode/groups/broken.json', error: expect.stringContaining('weights') }]);
    expect(resolveWatchedGroups([groups]).map((group) => [group.id, group.state])).toEqual([
      ['broken', 'invalidFile'],
      ['fine', 'ok'],
    ]);
  });

  it('a branch that cannot be read fails, and its last read keeps its groups', async () => {
    await project.group('nightly', { discoveryBranch: 'main' });
    const last = await read('main');
    const failed = await readBranchGroups({ projectRoot: project.projectRoot, branch: 'main', sha: 'f'.repeat(40) });
    expect(failed.success).toBe(false);
    // The caller passes the last successful read of each branch.
    expect(resolveWatchedGroups([last]).map((group) => group.id)).toEqual(['nightly']);
  });

  it('synthesizes the implicit default group when no watched branch has any group file or legacy daemon', async () => {
    await project.push('main', { '.lumpcode/groups/notes.md': 'not a group file' });
    const merged = resolveWatchedGroups([await read('main')], { implicitPrimaryBranch: 'main' });
    expect(merged).toEqual([
      {
        id: 'default',
        discoveryBranch: 'main',
        path: '',
        state: 'ok',
        implicit: true,
        config: { discoveryBranch: 'main', weights: {}, cron: { expression: '*/5 * * * *', timezone: 'UTC' }, disabled: false },
      },
    ]);
  });

  it('an inert group copy suppresses the implicit default group', async () => {
    await project.push('main', { '.lumpcode/groups/other.json': JSON.stringify({ discoveryBranch: 'dev' }) });
    const mainRead = await read('main');
    expect(mainRead.hasGroupFiles).toBe(true);
    expect(resolveWatchedGroups([mainRead], { implicitPrimaryBranch: 'main' })).toEqual([]);
  });

  it('a group file whose name is not a group id is invalidFile and suppresses the implicit default group', async () => {
    await project.push('main', { '.lumpcode/groups/nightly.v2.json': JSON.stringify({ discoveryBranch: 'main', cron: '0 2 * * *' }) });
    const mainRead = await read('main');
    expect(mainRead.hasGroupFiles).toBe(true);
    expect(mainRead.invalid).toEqual([
      { id: 'nightly.v2', path: '.lumpcode/groups/nightly.v2.json', error: expect.stringContaining('a group id uses [a-zA-Z0-9_-] only') },
    ]);
    expect(resolveWatchedGroups([mainRead], { implicitPrimaryBranch: 'main' }).map((group) => [group.id, group.state])).toEqual([
      ['nightly.v2', 'invalidFile'],
    ]);
  });

  it('a legacy .lumpcode/daemons/ entry suppresses the implicit default group', async () => {
    await project.push('main', { '.lumpcode/daemons/legacy.json': JSON.stringify({ discoveryBranch: 'main' }) });
    const mainRead = await read('main');
    expect(mainRead.hasLegacyDaemons).toBe(true);
    expect(resolveWatchedGroups([mainRead], { implicitPrimaryBranch: 'main' })).toEqual([]);
  });
});
