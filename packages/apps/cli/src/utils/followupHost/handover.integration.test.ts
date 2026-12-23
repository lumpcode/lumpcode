import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import {
  createFollowupHostProject,
  type FollowupHostModuleForTest,
  type FollowupHostProject,
  loadFollowupHostModule,
} from '../../testing/followupHostProject';
import { execGit } from '../execGit';
import { pollUntil } from '../pollUntil';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { workerLogFilePath } from '../workerPaths';

const ID = 'le-handover1';
const describePosix = process.platform === 'win32' ? describe.skip : describe;

const contextResult = (name: string, outcome: 'pushed' | 'notPushed') => ({
  context: { name, variables: {} },
  outcome,
  result: { succeeded: true, push: outcome === 'pushed', message: `did ${name}` },
});

// followup-host: unskip in the impl stage.
describePosix.skip('handoverToFollowup and spawnFollowupHost', () => {
  let p: FollowupHostProject;
  let mod: FollowupHostModuleForTest;

  beforeEach(async () => {
    mod = await loadFollowupHostModule();
    p = await createFollowupHostProject({ prefix: 'followup-handover-' });
    await p.writeLumpWithFollowup('  async followup() {},');
  });

  afterEach(async () => {
    await p.cleanup();
  });

  async function handover(pushed: boolean, spawnFollowupHost = vi.fn<(input: { followupId: string }) => unknown>()) {
    const resolvedResult = await readProjectLocalConfig({ localConfigFolderPath: p.localConfigFolderPath });
    if (!resolvedResult.success) throw new Error(resolvedResult.data);
    const resolved = resolvedResult.data;
    const result = await mod.handoverToFollowup({
      lumpExecution: p.lumpExecution({ id: ID, lumpName: 'fl', contextNames: ['a', 'b'] }),
      resolved,
      branch: p.workBranch,
      worktreePath: p.workspacePath,
      contextResults: [contextResult('a', pushed ? 'pushed' : 'notPushed'), contextResult('b', 'notPushed')],
      pushed,
      executedSha: execGit('rev-parse origin/main', p.projectRoot),
      logger: createSpyLogger(),
      globalConfigFolderPath: p.globalConfigFolderPath,
      projectRoot: p.projectRoot,
      spawnFollowupHost,
    });
    return { result, spawnFollowupHost };
  }

  it.each([true, false])('writes followups/<id>.json (pushed: %s) and spawns the host for it', async (pushed) => {
    const { result, spawnFollowupHost } = await handover(pushed);

    expect(result).toEqual({ success: true, data: { handedOver: true } });
    expect(spawnFollowupHost).toHaveBeenCalledTimes(1);
    expect(spawnFollowupHost).toHaveBeenCalledWith(expect.objectContaining({ followupId: ID }));
    const record = await p.readRecord(ID);
    expect(record).toMatchObject({
      version: 1,
      id: ID,
      lumpName: 'fl',
      discoveryBranch: 'main',
      baseBranch: 'main',
      workBranch: p.workBranch,
      pushed,
      workspacePath: p.workspacePath,
      startedAt: expect.any(String),
      once: {},
      state: {},
      calls: [],
      contexts: [
        { context: { name: 'a' }, pushed },
        { context: { name: 'b' }, pushed: false },
      ],
    });
    expect(record?.closeRequest).toBeUndefined();
    expect(record?.backoff).toBeUndefined();
  });

  it('a spawn that throws fails the handover (the executor then removes the worktree) and leaves no record', async () => {
    const { result } = await handover(true, vi.fn(() => {
      throw new Error('spawn EAGAIN');
    }));

    expect(result.success).toBe(false);
    expect(await p.readRecord(ID)).toBeUndefined();
  });

  it('spawnFollowupHost starts the followup-host entry detached in its own process group, input on stdin, output to worker.log', async () => {
    const bundle = path.join(p.filesDir, 'bundle.cjs');
    const out = p.marker('entry.json');
    await fs.writeFile(bundle, `let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ entry: process.env.LUMPCODE_INTERNAL_ENTRY, input: JSON.parse(data) }));
  process.stderr.write('host stderr line\\n');
  setTimeout(() => undefined, 3000);
});
`);
    const child = mod.spawnFollowupHost({ ...p.worker, followupId: ID, projectRoot: p.projectRoot, entryScript: bundle });
    try {
      await pollUntil({ timeoutMs: 10_000, intervalMs: 20, timeoutError: 'the entry never ran', poll: async () => ((await p.hasMarker('entry.json')) ? true : undefined) });

      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
        entry: 'followup-host',
        input: expect.objectContaining({ followupId: ID, projectRoot: p.projectRoot, globalConfigFolderPath: p.globalConfigFolderPath, projectName: p.worker.projectName }),
      });
      const pgid = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(child.pid)], { encoding: 'utf8' }).trim());
      expect(pgid).toBe(child.pid);
      await pollUntil({
        timeoutMs: 5_000,
        intervalMs: 20,
        timeoutError: 'no stderr in worker.log',
        poll: async () => ((await fs.readFile(workerLogFilePath(p.worker), 'utf8').catch(() => '')).includes('host stderr line') ? true : undefined),
      });
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }
  });
});
