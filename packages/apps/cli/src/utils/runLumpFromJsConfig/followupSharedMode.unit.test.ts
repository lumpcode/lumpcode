import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import type { LumpJsConfig } from '../../types';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { workerFollowupsDirPath } from '../workerPaths';
import { writeJsonFile } from '../writeJsonFile';
import { runLumpFromJsConfig } from './main';

vi.mock('@lumpcode/core', async () => {
  const actual = await vi.importActual<typeof core>('@lumpcode/core');
  return { ...actual, runLump: vi.fn() };
});

const SHARED_WARNING = 'Followup is not started in shared mode; continuing without followup.';

// followup-api: unskip in the impl stage.
describe('runLumpFromJsConfig: followup in shared mode', () => {
  let projectRoot: string;
  let remoteDir: string;
  let localConfigFolderPath: string;
  let globalConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-followup-shared-' }));
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode: 'shared', primaryBranch: 'main' } });
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-followup-shared' } });
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    vi.mocked(core.runLump).mockReset();
    vi.mocked(core.runLump).mockResolvedValue(core.success({
      result: { branchName: 'lump/my-lump/ctx1', contextNames: ['ctx1'] },
    } as unknown as core.RunLumpOutput));
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
  });

  async function run(followup: unknown) {
    const logger = createSpyLogger();
    const jsConfig = {
      contexts: [{ name: 'ctx1', variables: {} }],
      workflow: async () => undefined,
      ...(followup !== undefined ? { followup } : {}),
    } as unknown as LumpJsConfig;
    const result = await runLumpFromJsConfig({
      jsConfig,
      lumpName: 'my-lump',
      localConfigFolderPath,
      globalConfigFolderPath,
      sourceProjectRoot: projectRoot,
      logger,
    });
    return { result, logger };
  }

  it.skip('warns once, never calls followup, and still runs the lump', async () => {
    const followup = vi.fn(async () => undefined);
    const { result, logger } = await run(followup);

    expect(result.success).toBe(true);
    expect(core.runLump).toHaveBeenCalledTimes(1);
    expect(followup).not.toHaveBeenCalled();
    expect(logger.warnings.filter((message) => message === SHARED_WARNING)).toHaveLength(1);
    const followupsDir = workerFollowupsDirPath({ globalConfigFolderPath, projectName: 'run-followup-shared' });
    expect(await fs.readdir(followupsDir).catch(() => [])).toEqual([]);
  });

  it.skip('does not warn without followup', async () => {
    const { result, logger } = await run(undefined);
    expect(result.success).toBe(true);
    expect(logger.warnings).not.toContain(SHARED_WARNING);
  });
});
