import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as nodePath from 'node:path';

import { pollUntil, pollUntilPathExists, workerDirPath, workerLogFilePath, workerQueueDirPath } from '../../utils';
import { parseRunningFileName } from '../../utils/fileQueue';
import type { WorkerStatus } from '../../utils/readWorkerStatus';
import { listLiveWorkerLockHolders, listLiveWorkerProcessLockHolders } from '../../utils/workerLocks';
import { workerLocksDirPath } from '../../utils/workerPaths';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import type { E2eProject } from './createE2eProject';
import { runE2eCli } from './e2eCli';
import { git } from './gitHelpers';
import { waitForRemoteMarker } from './markerAssertions';
import type { RunCliResult } from './runCli';

/** The worker folder of the project under its isolated HOME, and the files tests read there. */
export function workerPathsForProject(project: E2eProject) {
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: project.projectName };
    return {
        worker,
        workerDir: workerDirPath(worker),
        logFilePath: workerLogFilePath(worker),
        executionQueueDir: workerQueueDirPath({ ...worker, queue: 'execution' }),
        dueQueueDir: workerQueueDirPath({ ...worker, queue: 'due' }),
    };
}

/** Polls until a file exists or the timeout elapses. */
export async function waitForPath(filePath: string, timeoutMs = 60_000): Promise<void> {
    await pollUntilPathExists({ filePath, timeoutMs, intervalMs: 100 });
}

/** Guards against accidentally pointing e2e runs at the real user profile directory. */
export function assertHomeIsolated(project: E2eProject): void {
    const realHome = os.homedir();
    if (project.homeDir === realHome) throw new Error('E2E homeDir must not equal os.homedir()');
    if (process.env.HOME && project.homeDir === process.env.HOME) throw new Error('E2E homeDir must not equal process.env.HOME');
    if (process.env.USERPROFILE && project.homeDir === process.env.USERPROFILE) throw new Error('E2E homeDir must not equal process.env.USERPROFILE');
}

/** `worker.log` so far ('' before the worker wrote it). */
export function readWorkerLog(project: E2eProject): string {
    const { logFilePath } = workerPathsForProject(project);
    return existsSync(logFilePath) ? readFileSync(logFilePath, 'utf8') : '';
}

/** `lumpcode worker-status --json`: the worker-status shape. */
export async function readWorkerStatusJson(project: E2eProject): Promise<WorkerStatus> {
    const result = await runE2eCli({ project, args: ['worker-status', '--json'] });
    if (result.code !== 0) throw new Error(`worker-status failed: ${result.json.messages.join(' ')}\n${result.stderr || result.stdout}`);
    return result.json.data as unknown as WorkerStatus;
}

/** Polls `worker-status --json` until `predicate` holds; returns that status. */
export async function waitForWorkerStatus(input: {
    project: E2eProject;
    predicate: (status: WorkerStatus) => boolean;
    timeoutMs?: number;
    what?: string;
}): Promise<WorkerStatus> {
    let last: WorkerStatus | undefined;
    const found = await pollUntil({
        timeoutMs: input.timeoutMs ?? 120_000,
        intervalMs: 500,
        timeoutError: () =>
            new Error(`Timed out waiting for worker-status: ${input.what ?? 'predicate'}\nlast: ${JSON.stringify(last, null, 2)}\nworker.log:\n${readWorkerLog(input.project).slice(-4000)}`),
        poll: async () => {
            last = await readWorkerStatusJson(input.project);
            return input.predicate(last) ? last : undefined;
        },
    });
    return found!;
}

/** The execution queue's files of one folder, read straight from disk. */
export function readExecutionQueue(project: E2eProject, folder: 'queued' | 'running' | 'done'): Array<LumpExecutionFile & { owner?: { pid: number; startId: string } }> {
    const dir = nodePath.join(workerPathsForProject(project).executionQueueDir, folder);
    const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json') && !name.startsWith('.')) : [];
    return names.flatMap((name) => {
        try {
            const item = JSON.parse(readFileSync(nodePath.join(dir, name), 'utf8')) as LumpExecutionFile;
            const owner = folder === 'running' ? parseRunningFileName(name) : undefined;
            return [{ ...item, ...(owner ? { owner: { pid: owner.pid, startId: owner.startId } } : {}) }];
        } catch {
            return [];
        }
    });
}

/** Treats `stop` responses that mean nothing is running as success during teardown. */
function isNotRunningStop(result: RunCliResult): boolean {
    return /not running/i.test(result.json.messages.join(' '));
}

/** `lumpcode stop --force` for teardown: ignores "not running"; throws on any other failure. */
export async function stopWorkerSafely(project: E2eProject): Promise<void> {
    const result = await runE2eCli({ project, args: ['stop', '--json', '--force'] });
    if (result.code === 0 || isNotRunningStop(result)) return;
    throw new Error(`stop failed: ${result.json.messages.join(' ')}\n${result.stderr || result.stdout}`);
}

/** The primary branch from the project's local.json (first non-glob `primaryBranches` entry, else `primaryBranch`, else main). */
export function e2ePrimaryBranch(project: E2eProject): string {
    const local = JSON.parse(readFileSync(nodePath.join(project.projectRoot, '.lumpcode', 'local.json'), 'utf8')) as {
        primaryBranch?: string;
        primaryBranches?: string[];
    };
    return local.primaryBranches?.find((branch) => !/[*?]/.test(branch)) ?? local.primaryBranch ?? 'main';
}

/** Every second (croner seconds field): the group is due at the orchestrator's next tick. */
export const E2E_GROUP_CRON = '* * * * * *';

/**
 * Commits `.lumpcode/groups/<id>.json` (every second, `include` when given) on the project's
 * primary branch through a scratch clone, so the orchestrator's next tick fires it.
 */
export function pushE2eGroup(input: { project: E2eProject; id?: string; include?: string; group?: Record<string, unknown> }): void {
    const primary = e2ePrimaryBranch(input.project);
    const clone = mkdtempSync(nodePath.join(os.tmpdir(), 'lump-e2e-group-'));
    const run = (...args: string[]) => execFileSync('git', args, { cwd: clone, stdio: 'pipe' });
    try {
        run('clone', '-q', '--branch', primary, input.project.remoteDir, '.');
        run('config', 'user.email', 'e2e@example.com');
        run('config', 'user.name', 'e2e');
        mkdirSync(nodePath.join(clone, '.lumpcode', 'groups'), { recursive: true });
        const group = input.group ?? { discoveryBranch: primary, cron: E2E_GROUP_CRON, ...(input.include ? { include: input.include.split(',') } : {}) };
        writeFileSync(nodePath.join(clone, '.lumpcode', 'groups', `${input.id ?? 'e2e'}.json`), JSON.stringify(group));
        run('add', '-A');
        run('commit', '-q', '-m', 'e2e group');
        run('push', '-q', 'origin', primary);
    } finally {
        rmSync(clone, { recursive: true, force: true });
    }
}

/** Live holders of the discovery worktree slot locks (a branch-discovery child still moving a slot). */
async function liveDiscoverySlotLockHolders(project: E2eProject) {
    const { worker } = workerPathsForProject(project);
    const slotsDir = workerLocksDirPath({ ...worker, name: 'discoveryWorktreeSlots' });
    const slots = existsSync(slotsDir) ? readdirSync(slotsDir).filter((name) => /^\d+$/.test(name)) : [];
    const holders = await Promise.all(slots.map((index) => listLiveWorkerLockHolders({ ...worker, name: `discoveryWorktreeSlots/${index}` })));
    return holders.flat();
}

/** Polls until no supervisor, orchestrator or discovery worktree slot lock holder is live. */
export async function waitForWorkerGone(project: E2eProject, timeoutMs = 45_000): Promise<void> {
    const { worker } = workerPathsForProject(project);
    await pollUntil({
        timeoutMs,
        intervalMs: 200,
        timeoutError: `The worker of ${project.projectName} did not exit within ${timeoutMs} ms`,
        poll: async () => {
            const live = [
                ...(await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })),
                ...(await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' })),
                ...(await liveDiscoverySlotLockHolders(project)),
            ];
            return live.length === 0 ? true : undefined;
        },
    });
}

/** `lumpcode start --json`, failing the test on a non-zero exit; returns the supervisor pid. */
export async function startWorker(project: E2eProject, args: string[] = []): Promise<{ pid: number; status: string }> {
    const started = await runE2eCli({ project, args: ['start', '--json', ...args] });
    if (started.code !== 0) throw new Error(`start failed: ${started.json.messages.join(' ')}\n${started.stderr || started.stdout}`);
    return started.json.data as { pid: number; status: string };
}

export type DetachedWorkerOutput = { workerLog: string };

/**
 * One worker round, as an operator runs it: commits an every-second group (`pushE2eGroup`, unless
 * `group: false` because the project already has one), `lumpcode start`, waits for the remote
 * e2e markers, then `stop --force` and waits for the supervisor and the orchestrator to exit.
 */
export async function runWorkerUntilMarkers(input: {
    project: E2eProject;
    include?: string;
    group?: false;
    waitFor: { lumpName: string; contextName: string }[];
    timeoutMs?: number;
}): Promise<DetachedWorkerOutput> {
    if (input.group !== false) pushE2eGroup({ project: input.project, ...(input.include ? { include: input.include } : {}) });
    await startWorker(input.project);
    try {
        await Promise.all(
            input.waitFor.map((target) =>
                waitForRemoteMarker({ remoteDir: input.project.remoteDir, lumpName: target.lumpName, contextName: target.contextName, timeoutMs: input.timeoutMs ?? 150_000 }),
            ),
        ).catch((error: unknown) => {
            throw new Error(`${error instanceof Error ? error.message : String(error)}\nworker.log:\n${readWorkerLog(input.project).slice(-6000)}`);
        });
        return { workerLog: readWorkerLog(input.project) };
    } finally {
        await stopWorkerSafely(input.project);
        await waitForWorkerGone(input.project);
    }
}

export type WorkerProcessTarget = 'supervisor' | 'orchestrator' | { executorOf: string };

/** The pid of a worker process: from its lock (supervisor, orchestrator) or its running/ file (an executor, by LumpExecution id). */
export async function workerProcessPid(project: E2eProject, target: WorkerProcessTarget): Promise<number | undefined> {
    if (typeof target === 'string') {
        const [holder] = await listLiveWorkerProcessLockHolders({ ...workerPathsForProject(project).worker, process: target });
        return holder?.pid;
    }
    return readExecutionQueue(project, 'running').find((item) => item.id === target.executorOf)?.owner?.pid;
}

/** `kill -9` of the supervisor, the orchestrator or an executor; returns the pid killed. */
export async function killWorkerProcess(project: E2eProject, target: WorkerProcessTarget): Promise<number> {
    const pid = await workerProcessPid(project, target);
    if (pid === undefined) throw new Error(`no live ${typeof target === 'string' ? target : `executor of ${target.executorOf}`} to kill`);
    process.kill(pid, 'SIGKILL');
    await pollUntil({ timeoutMs: 10_000, intervalMs: 50, timeoutError: `pid ${pid} survived SIGKILL`, poll: () => (isAlive(pid) ? undefined : true) });
    return pid;
}

export function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The project's linked worktrees (paths) and its local `lump/*` branches. */
export function listLocalWorktreesAndLumpBranches(projectRoot: string): { worktrees: string[]; lumpBranches: string[] } {
    const worktrees = git('worktree list --porcelain', projectRoot)
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => line.slice('worktree '.length))
        .slice(1);
    const lumpBranches = git("for-each-ref '--format=%(refname:short)' refs/heads/lump", projectRoot).split('\n').filter(Boolean);
    return { worktrees, lumpBranches };
}

/** Where gated lumps of a project wait: `<HOME>/gates` (the executor's HOME is the project's isolated one). */
export function gateDirOf(project: E2eProject): string {
    return nodePath.join(project.homeDir, 'gates');
}

/**
 * A lump `workflowSource` whose context waits for a gate in `$HOME/gates` (`gateDirOf`): it writes
 * `<lump>-<ctx>.pid` (its shell process, an agent call the executor tracks), appends
 * `<lump> <ctx>` to `runs.log`, waits until `<lump>.open` exists, then writes its e2e marker.
 */
export function gatedWorkflowSource(input: { lumpName: string }): string {
    const script = [
        "const fs=require('node:fs'),path=require('node:path');",
        'const dir=process.env.GATE_DIR,id=process.env.GATE_LUMP+"-"+process.env.GATE_CTX;',
        'fs.mkdirSync(dir,{recursive:true});',
        'fs.writeFileSync(path.join(dir,id+".pid"),String(process.pid));',
        'fs.appendFileSync(path.join(dir,"runs.log"),process.env.GATE_LUMP+" "+process.env.GATE_CTX+"\\n");',
        'const open=path.join(dir,process.env.GATE_LUMP+".open");',
        'const timer=setInterval(()=>{if(!fs.existsSync(dir))process.exit(1);if(!fs.existsSync(open))return;clearInterval(timer);',
        'fs.mkdirSync(path.dirname(process.env.MARKER),{recursive:true});fs.writeFileSync(process.env.MARKER,"");},100);',
    ].join('');
    return `async ({ context, shell }: any) => {
    await shell({ executable: process.env.LUMPCODE_E2E_NODE || 'node', args: ['-e', ${JSON.stringify(script)}] }, {
      env: { GATE_DIR: process.env.HOME + '/gates', GATE_LUMP: ${JSON.stringify(input.lumpName)}, GATE_CTX: context.name, MARKER: '.lumpcode/e2e-markers/${input.lumpName}/' + context.name + '.done' },
    });
    return { message: 'gate opened' };
  }`;
}

/** Opens the gate of a lump made with `gatedWorkflowSource`: its waiting and future contexts finish. */
export function openGate(gateDir: string, lumpName: string): void {
    mkdirSync(gateDir, { recursive: true });
    writeFileSync(nodePath.join(gateDir, `${lumpName}.open`), '');
}

/** `<lump> <ctx>` lines of `runs.log`: each start of a gated context. */
export function gatedRuns(gateDir: string): string[] {
    const file = nodePath.join(gateDir, 'runs.log');
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

/** The pid a gated context's shell call wrote. */
export function gatedPid(gateDir: string, lumpName: string, contextName: string): number | undefined {
    const file = nodePath.join(gateDir, `${lumpName}-${contextName}.pid`);
    return existsSync(file) ? Number(readFileSync(file, 'utf8')) : undefined;
}
