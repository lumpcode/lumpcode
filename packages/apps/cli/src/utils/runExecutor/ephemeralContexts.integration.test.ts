import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import type { BranchDiscoveryLines } from '../../types/BranchDiscovery';
import { discoverBranch } from '../discoverBranch';
import { execGit } from '../execGit';
import { getGitCommitMessage } from '../getGitCommitMessage';
import { planIndependentLumpExecution } from '../planIndependentLumpExecution';
import { readOwnStartId } from '../processStartId';
import { runExecutor } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

const LUMP = 'ephemeral-lump';
let project: Project | undefined;
let counterFile: string | undefined;

afterEach(async () => {
  await project?.cleanup();
  project = undefined;
  if (counterFile) {
    await fs.rm(counterFile, { force: true });
    counterFile = undefined;
  }
});

async function discoverPlanAndExecute(p: Project, beforeExecute?: (contextName: string) => void) {
  const logger = createSpyLogger();
  const discovered = await discoverBranch({
    projectRoot: p.projectRoot,
    globalConfigFolderPath: p.globalConfigFolderPath,
    logger,
    slotWaitTimeoutMs: 5_000,
    discovery: { branch: 'main', lumps: [{ lumpName: LUMP, triggers: ['run'] }] },
  });
  if (!discovered.success) throw new Error(discovered.data);
  if (!discovered.data.ok) throw new Error(discovered.data.error);

  const lines = (discovered.data as BranchDiscoveryLines).lines;
  const owner = { pid: process.pid, startId: await readOwnStartId() };
  const planned = await planIndependentLumpExecution({
    projectRoot: p.projectRoot,
    globalConfigFolderPath: p.globalConfigFolderPath,
    projectName: EXECUTOR_TEST_PROJECT,
    lumpName: LUMP,
    lines,
    owner,
    logger,
    queue: p.queue,
  });
  if (!planned.success) throw new Error(planned.data);
  if (planned.data.kind !== 'planned') throw new Error(planned.data.message);

  const { lumpExecution } = planned.data;
  beforeExecute?.(lumpExecution.contextNames[0]!);

  const ran = await runExecutor({
    lumpExecutionId: lumpExecution.id,
    claim: false,
    globalConfigFolderPath: p.globalConfigFolderPath,
    projectRoot: p.projectRoot,
    logger,
  });
  if (!ran.success) throw new Error(ran.data);
  return ran.data;
}

describe('runExecutor with persisted planned contexts', () => {
  it('runs a non-deterministic ephemeral contexts() lump to push without re-calling contexts()', async () => {
    counterFile = path.join(os.tmpdir(), `ephemeral-ctx-calls-${process.pid}-${Date.now()}.txt`);
    project = await createExecutorProject({ prefix: 'executor-ephemeral-' });
    await project.writeLump(LUMP, `const fs = require('node:fs');
export default {
  baseBranch: ({ contexts }) => {
    if (contexts.length === 0) throw new Error('expected discovered contexts');
    return 'main';
  },
  contexts() {
    const file = ${JSON.stringify(counterFile)};
    const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1;
    fs.writeFileSync(file, String(n));
    const name = 'ephemeral-run-' + n + '-' + Date.now();
    return [{ name, variables: { runId: name, callCount: n, nested: { ok: true } } }];
  },
  async workflow({ context, shell }) {
    const ran = await shell('printf %s ' + JSON.stringify(JSON.stringify(context.variables)) + ' > out.json');
    if (!ran.succeeded) return { succeeded: false, push: false, message: ran.output };
    return { message: 'ran ' + context.name };
  },
};
`);

    const { lumpExecution, result } = await discoverPlanAndExecute(project);

    expect(result.status, result.message).toBe('pushed');
    expect(result.droppedContexts).toEqual([]);
    expect(result.ranContexts).toEqual(lumpExecution.contextNames);
    const contextName = lumpExecution.contextNames[0]!;
    expect(readFileSync(counterFile, 'utf8')).toBe('1');
    expect(JSON.parse(execGit(`show lump/${LUMP}/${contextName}:out.json`, project.remoteDir))).toEqual({
      runId: contextName,
      callCount: 1,
      nested: { ok: true },
    });
  });

  it('still drops a planned context finished on origin after planning without re-calling contexts()', async () => {
    counterFile = path.join(os.tmpdir(), `ephemeral-ctx-drop-${process.pid}-${Date.now()}.txt`);
    project = await createExecutorProject({ prefix: 'executor-ephemeral-drop-' });
    await project.writeLump(LUMP, `const fs = require('node:fs');
export default {
  contexts() {
    const file = ${JSON.stringify(counterFile)};
    const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1;
    fs.writeFileSync(file, String(n));
    return [{ name: 'ephemeral-run-' + n, variables: { n } }];
  },
  async workflow() {
    return { message: 'should not run' };
  },
};
`);

    const { lumpExecution, result } = await discoverPlanAndExecute(project, (contextName) => {
      execGit(`commit --allow-empty -m "${getGitCommitMessage({ lumpName: LUMP, contextName })}"`, project!.projectRoot);
      execGit('push origin main', project!.projectRoot);
    });

    expect(result.status).toBe('nothingToDo');
    expect(result.droppedContexts).toEqual([
      { name: lumpExecution.contextNames[0]!, reason: `Context "${lumpExecution.contextNames[0]!}" is not toDo (it is finished).` },
    ]);
    expect(readFileSync(counterFile, 'utf8')).toBe('1');
  });

  it('fails cleanly via Zod validation when a queued LumpExecution on disk is missing contexts', async () => {
    project = await createExecutorProject({ prefix: 'executor-invalid-queue-' });
    const invalid = { ...project.lumpExecution({ id: 'le-bad00001', lumpName: LUMP, contextNames: ['a'] }) } as Record<string, unknown>;
    delete invalid.contexts;
    await project.queue.enqueue(invalid as never);

    const ran = await runExecutor({
      lumpExecutionId: 'le-bad00001',
      claim: true,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectRoot: project.projectRoot,
      logger: createSpyLogger(),
    });

    expect(ran.success).toBe(false);
    if (ran.success) return;
    expect(ran.data).toContain('Invalid LumpExecution');
    expect(ran.data).toContain('contexts');
    const done = await project.queue.list('done');
    expect(done.find((entry) => entry.item.id === 'le-bad00001')?.item.result?.status).toBe('failed');
  });
});
