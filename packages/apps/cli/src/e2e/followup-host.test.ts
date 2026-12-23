import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { pollUntil } from '../utils';
import {
  type E2eProject,
  expectCliOk,
  git,
  isAlive,
  listLocalWorktreesAndLumpBranches,
  readWorkerLog,
  runE2eCli,
  startWorker,
  useE2eProjects,
  workerPathsForProject,
} from './harness';

const TEST_TIMEOUT_MS = 360_000;
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/** A lump `fl` on README whose workflow pushes and whose `followup` (host process) writes its pid to `$HOME/followup/<n>.pid`. */
function followupLumpConfigTs(followupBody = ''): string {
  return `export default {
  contexts: [{ name: 'README', variables: {} }],
  numberOfContextsPerBranch: 1,
  async workflow({ workspacePath }: any) {
    const fs = await import('node:fs');
    fs.writeFileSync(workspacePath + '/followup-work.txt', 'work');
    return { message: 'work' };
  },
  async followup() {
    const fs = await import('node:fs');
    const dir = process.env.HOME + '/followup';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/' + Date.now() + '.pid', String(process.pid));
    ${followupBody}
  },
};
`;
}

function hostPids(project: E2eProject): number[] {
  const dir = path.join(project.homeDir, 'followup');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().map((name) => Number(readFileSync(path.join(dir, name), 'utf8')));
}

function followupRecords(project: E2eProject): Array<Record<string, unknown>> {
  const dir = path.join(workerPathsForProject(project).workerDir, 'followups');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>);
}

const waitFor = <T>(what: string, poll: () => T | undefined | Promise<T | undefined>, timeoutMs = 150_000) =>
  pollUntil({ timeoutMs, intervalMs: 300, timeoutError: what, poll });

describePosix('followup host (detached)', () => {
  const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

  async function runWithFollowup(followupBody?: string) {
    const project = await createProject({ lumps: [{ name: 'fl', configTs: followupLumpConfigTs(followupBody) }] });
    const run = await runE2eCli({ project, args: ['run', 'fl', '--json'] });
    expectCliOk(run, 'run');
    return { project, run };
  }

  it('FOLLOWUP-H1 run hands over to a detached host (own process group) and warns that no supervisor runs; a deleted work branch closes it once the worker runs', async () => {
    const { project, run } = await runWithFollowup();
    const output = run.stdout + run.stderr;
    expect(output).toContain('lumpcode start');
    expect(output).toMatch(/lumpcode followup-close le-/);

    const [pid] = await waitFor('the host never ran followup', () => (hostPids(project).length > 0 ? hostPids(project) : undefined));
    expect(isAlive(pid!)).toBe(true);
    expect(Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim())).toBe(pid);
    const [record] = followupRecords(project);
    expect(record).toMatchObject({ lumpName: 'fl', pushed: true, owner: { pid } });
    expect(listLocalWorktreesAndLumpBranches(project.projectRoot).lumpBranches).toContain(record!.workBranch);

    git(`branch -D ${String(record!.workBranch)}`, project.remoteDir);
    await startWorker(project);

    await waitFor('the followup never closed', () => (followupRecords(project).length === 0 && !isAlive(pid!) ? true : undefined));
    expect(listLocalWorktreesAndLumpBranches(project.projectRoot).lumpBranches).toEqual([]);
  }, TEST_TIMEOUT_MS);

  it('FOLLOWUP-H2 kill -9 of the host: the supervisor relaunches it after backoff, keeping the worktree; stop --force and restart leave the host running', async () => {
    const { project } = await runWithFollowup();
    const [first] = await waitFor('the host never ran followup', () => (hostPids(project).length > 0 ? hostPids(project) : undefined));
    await startWorker(project);

    process.kill(first!, 'SIGKILL');
    const relaunched = await waitFor('the supervisor never relaunched the host', () => {
      const pids = hostPids(project);
      return pids.length >= 2 && isAlive(pids.at(-1)!) ? pids.at(-1) : undefined;
    });
    expect(followupRecords(project)[0]).toMatchObject({ backoff: { attempts: 1 }, owner: { pid: relaunched } });
    expect(listLocalWorktreesAndLumpBranches(project.projectRoot).lumpBranches).toHaveLength(1);

    expectCliOk(await runE2eCli({ project, args: ['stop', '--force', '--json'] }), 'stop --force');
    expect(isAlive(relaunched!)).toBe(true);
    expectCliOk(await runE2eCli({ project, args: ['restart', '--json'] }), 'restart');
    expect(isAlive(relaunched!)).toBe(true);
  }, TEST_TIMEOUT_MS);

  it('FOLLOWUP-H3 an unhandled rejection in a followup listener exits the host with 1, logged to worker.log; the record is kept for the supervisor', async () => {
    const { project } = await runWithFollowup("setTimeout(() => { void Promise.reject(new Error('listener boom')); }, 200);");
    const [pid] = await waitFor('the host never ran followup', () => (hostPids(project).length > 0 ? hostPids(project) : undefined));

    await waitFor('the host never exited', () => (!isAlive(pid!) ? true : undefined), 30_000);
    expect(readWorkerLog(project)).toContain('listener boom');
    expect(followupRecords(project)).toHaveLength(1);
  }, TEST_TIMEOUT_MS);

  it('FOLLOWUP-H4 followup-close on a dead host whose followup starts a refd timer spawns a host and exits cleanly', async () => {
    const { project } = await runWithFollowup('setInterval(() => undefined, 1000);');
    const [pid] = await waitFor('the host never ran followup', () => (hostPids(project).length > 0 ? hostPids(project) : undefined));
    const [record] = followupRecords(project);
    process.kill(pid!, 'SIGKILL');
    await waitFor('the host never died', () => (!isAlive(pid!) ? true : undefined), 10_000);

    const closed = await runE2eCli({ project, args: ['followup-close', String(record!.id), '--json'] });
    expectCliOk(closed, 'followup-close');
    expect(closed.json.data).toEqual({ id: record!.id, status: 'closed' });
    expect(followupRecords(project)).toEqual([]);
  }, TEST_TIMEOUT_MS);
});
