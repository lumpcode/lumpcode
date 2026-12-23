import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { followupRecordForTest, followupsDirForTest } from '../../testing/followupRecordFixtures';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { lumpTranscriptFilePath } from '../lumpTranscriptFilePath';
import { noopLogger } from '../noopLogger';
import { workerLogFilePath } from '../workerPaths';
import { retainLumpcodeLogs } from './main';

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT_NAME = 'demo';

async function setMtime(filePath: string, ageDays: number): Promise<void> {
  const when = new Date(Date.now() - ageDays * DAY_MS);
  await fs.utimes(filePath, when, when);
}

describe('retainLumpcodeLogs', () => {
  let projectRoot: string;
  let globalConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, globalConfigFolderPath } = await createTempTestDirs({
      prefix: 'lump-retain-',
    }));
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    vi.restoreAllMocks();
  });

  function input(overrides: { maxAgeDays?: number } = {}) {
    return {
      projectRoot,
      projectName: PROJECT_NAME,
      globalConfigFolderPath,
      logger: noopLogger,
      ...overrides,
    };
  }

  async function writeTranscript(opts: {
    lumpName: string;
    discoveryBranch: string;
    ageDays: number;
  }): Promise<string> {
    const pathResult = lumpTranscriptFilePath({
      projectRoot,
      lumpName: opts.lumpName,
      discoveryBranch: opts.discoveryBranch,
      lumpExecutionId: 'le-retained000000',
    });
    expect(pathResult.success).toBe(true);
    if (!pathResult.success) throw new Error('unreachable');
    await fs.mkdir(path.dirname(pathResult.data), { recursive: true });
    await fs.writeFile(pathResult.data, 'session\n', 'utf8');
    await setMtime(pathResult.data, opts.ageDays);
    return pathResult.data;
  }

  async function writeHistory(opts: {
    lumpName: string;
    contextName: string;
    ageDays: number;
  }): Promise<string> {
    const filePath = lumpHistoryFilePath({
      projectRoot,
      lumpName: opts.lumpName,
      contextName: opts.contextName,
    });
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, '[]\n', 'utf8');
    await setMtime(filePath, opts.ageDays);
    return filePath;
  }

  it('deletes transcript and history files older than 14 days and keeps fresher ones', async () => {
    const oldTranscript = await writeTranscript({
      lumpName: 'alpha',
      discoveryBranch: 'dev',
      ageDays: 15,
    });
    const freshTranscript = await writeTranscript({
      lumpName: 'alpha',
      discoveryBranch: 'main',
      ageDays: 1,
    });
    const oldHistory = await writeHistory({
      lumpName: 'alpha',
      contextName: 'oldCtx',
      ageDays: 20,
    });
    const freshHistory = await writeHistory({
      lumpName: 'alpha',
      contextName: 'newCtx',
      ageDays: 2,
    });

    const result = await retainLumpcodeLogs(input());
    expect(result.success).toBe(true);

    await expect(fs.access(oldTranscript)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(freshTranscript)).resolves.toBeUndefined();
    await expect(fs.access(oldHistory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(freshHistory)).resolves.toBeUndefined();
    await expect(
      fs.stat(path.dirname(oldHistory)),
    ).resolves.toMatchObject({ isDirectory: expect.any(Function) });
    expect((await fs.stat(path.dirname(oldHistory))).isDirectory()).toBe(true);
  });

  it('treats omitted maxAgeDays as 14 days', async () => {
    const oldTranscript = await writeTranscript({
      lumpName: 'beta',
      discoveryBranch: 'dev',
      ageDays: 15,
    });
    const borderline = await writeTranscript({
      lumpName: 'beta',
      discoveryBranch: 'main',
      ageDays: 13,
    });

    const result = await retainLumpcodeLogs(input());
    expect(result.success).toBe(true);
    await expect(fs.access(oldTranscript)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(borderline)).resolves.toBeUndefined();
  });

  it('maxAgeDays 0 deletes and trims nothing', async () => {
    const oldTranscript = await writeTranscript({
      lumpName: 'gamma',
      discoveryBranch: 'dev',
      ageDays: 40,
    });
    const oldHistory = await writeHistory({
      lumpName: 'gamma',
      contextName: 'ctx',
      ageDays: 40,
    });
    const logFilePath = workerLogFilePath({ globalConfigFolderPath, projectName: PROJECT_NAME });
    await fs.mkdir(path.dirname(logFilePath), { recursive: true });
    const oldLog = '2020-01-01T00:00:00.000Z ancient\n';
    await fs.writeFile(logFilePath, oldLog, 'utf8');

    const result = await retainLumpcodeLogs({ ...input({ maxAgeDays: 0 }), worker: true });
    expect(result.success).toBe(true);
    await expect(fs.access(oldTranscript)).resolves.toBeUndefined();
    await expect(fs.access(oldHistory)).resolves.toBeUndefined();
    expect(await fs.readFile(logFilePath, 'utf8')).toBe(oldLog);
  });

  it('succeeds when transcripts, history and the worker folder are missing', async () => {
    const result = await retainLumpcodeLogs(input({ maxAgeDays: 7 }));
    expect(result.success).toBe(true);
  });

  it('worker: rotates worker.log, and a live writer\'s next lines land in worker.log, where worker-log reads', async () => {
    const workerLog = workerLogFilePath({ globalConfigFolderPath, projectName: PROJECT_NAME });
    await fs.mkdir(path.dirname(workerLog), { recursive: true });
    await fs.writeFile(workerLog, `2020-01-01T00:00:00.000Z [orchestrator] info old line\n${new Date().toISOString()} [orchestrator] info recent line\n`);
    // A process that inherited the file (an orchestrator's stdout) keeps its descriptor.
    const writer = await fs.open(workerLog, 'a');
    try {
      expect((await retainLumpcodeLogs({ ...input({ maxAgeDays: 14 }), worker: true })).success).toBe(true);
      await writer.write('written after the rotation\n');
    } finally {
      await writer.close();
    }
    const rotated = await fs.readFile(`${workerLog}.1`, 'utf8');
    expect(rotated).toContain('old line');
    expect(rotated).toContain('recent line');
    expect(rotated).not.toContain('written after the rotation');
    expect(await fs.readFile(workerLog, 'utf8')).toBe('written after the rotation\n');

    // The rotated file goes once it is older than the retention period.
    await fs.appendFile(workerLog, `${new Date().toISOString()} [supervisor] info new line\n`);
    expect((await retainLumpcodeLogs({ ...input({ maxAgeDays: 14 }), worker: true })).success).toBe(true);
    await expect(fs.access(`${workerLog}.1`)).resolves.toBeUndefined();
    await setMtime(`${workerLog}.1`, 15);
    expect((await retainLumpcodeLogs({ ...input({ maxAgeDays: 14 }), worker: true })).success).toBe(true);
    await expect(fs.access(`${workerLog}.1`)).rejects.toThrow();
    expect(await fs.readFile(workerLog, 'utf8')).toContain('new line');
  });

  it('leaves 0.11 daemon and supervisor logs alone (stop removes them)', async () => {
    const daemonLog = path.join(globalConfigFolderPath, 'daemons', `${PROJECT_NAME}.global.daemon.log`);
    await fs.mkdir(path.dirname(daemonLog), { recursive: true });
    const contents = '2020-01-01T00:00:00.000Z old line\n';
    await fs.writeFile(daemonLog, contents, 'utf8');

    const result = await retainLumpcodeLogs({ ...input({ maxAgeDays: 1 }), worker: true });
    expect(result.success).toBe(true);
    expect(await fs.readFile(daemonLog, 'utf8')).toBe(contents);
  });

  // followup-host: unskip in the impl stage.
  it.skip('keeps an old <id>.log transcript whose id is an active followup, and deletes it once the record is gone', async () => {
    const transcriptOf = async (lumpExecutionId: string) => {
      const pathResult = lumpTranscriptFilePath({ projectRoot, lumpName: 'alpha', discoveryBranch: 'main', lumpExecutionId });
      if (!pathResult.success) throw new Error('unreachable');
      await fs.mkdir(path.dirname(pathResult.data), { recursive: true });
      await fs.writeFile(pathResult.data, 'session\n', 'utf8');
      await setMtime(pathResult.data, 30);
      return pathResult.data;
    };
    const active = await transcriptOf('le-active00000001');
    const ended = await transcriptOf('le-ended000000001');
    const followups = followupsDirForTest({ globalConfigFolderPath, projectName: PROJECT_NAME });
    await fs.mkdir(followups, { recursive: true });
    const recordPath = path.join(followups, 'le-active00000001.json');
    await fs.writeFile(recordPath, JSON.stringify(followupRecordForTest({ id: 'le-active00000001', lumpName: 'alpha', workspacePath: '/tmp/ws' })));

    expect((await retainLumpcodeLogs(input())).success).toBe(true);
    await expect(fs.access(active)).resolves.toBeUndefined();
    await expect(fs.access(ended)).rejects.toMatchObject({ code: 'ENOENT' });

    await fs.rm(recordPath);
    expect((await retainLumpcodeLogs(input())).success).toBe(true);
    await expect(fs.access(active)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
