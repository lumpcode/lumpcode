import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { Failure, Success } from '../../types';
import { failure } from '../failure';
import { isProcessAlive } from '../isProcessAlive';
import { nodeErrnoCode } from '../nodeErrnoCode';
import { success } from '../success';

const execFileAsync = promisify(execFile);

type UnixProcessTable = {
  childrenByParent: Map<number, number[]>;
  startTimeByPid: Map<number, string>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseUnixProcesses(stdout: string): UnixProcessTable {
  const childrenByParent = new Map<number, number[]>();
  const startTimeByPid = new Map<number, string>();

  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)(?:\s+(.+?))?\s*$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1] ?? '', 10);
    const ppid = Number.parseInt(match[2] ?? '', 10);
    if (Number.isNaN(pid) || Number.isNaN(ppid)) continue;

    const siblings = childrenByParent.get(ppid) ?? [];
    siblings.push(pid);
    childrenByParent.set(ppid, siblings);
    startTimeByPid.set(pid, match[3]?.trim() ?? '');
  }

  return { childrenByParent, startTimeByPid };
}

async function listUnixProcesses(): Promise<UnixProcessTable> {
  const env = { ...process.env, LC_ALL: 'C' };
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,lstart='], { env });
    return parseUnixProcesses(stdout);
  } catch {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid='], { env });
    return parseUnixProcesses(stdout);
  }
}

function collectDescendantPids(
  roots: readonly number[],
  childrenByParent: ReadonlyMap<number, number[]>,
): number[] {
  const ordered: number[] = [];
  const visited = new Set<number>();
  const queue: number[] = [];

  for (const root of roots) {
    if (visited.has(root)) continue;
    visited.add(root);
    queue.push(root);
  }

  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined) break;
    ordered.push(pid);
    for (const childPid of childrenByParent.get(pid) ?? []) {
      if (visited.has(childPid)) continue;
      visited.add(childPid);
      queue.push(childPid);
    }
  }

  return ordered;
}

export function selectRemainingUnixPids(input: {
  alive: readonly number[];
  before: UnixProcessTable;
  after: UnixProcessTable;
}): number[] {
  const { alive, before, after } = input;
  const surviving = alive.filter(
    (pid) => before.startTimeByPid.has(pid)
      && after.startTimeByPid.has(pid)
      && after.startTimeByPid.get(pid) === before.startTimeByPid.get(pid),
  );
  return collectDescendantPids(surviving, after.childrenByParent);
}

function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error: unknown) {
    const code = nodeErrnoCode(error);
    if (code !== 'ESRCH') {
      throw error;
    }
  }
}

async function killUnixProcessTreeImmediate(rootPid: number): Promise<void> {
  const { childrenByParent } = await listUnixProcesses();
  const pids = collectDescendantPids([rootPid], childrenByParent);
  for (let index = pids.length - 1; index >= 0; index -= 1) {
    killPid(pids[index]!, 'SIGKILL');
  }
}

async function killUnixProcessTreeWithGrace(rootPid: number, graceMs: number): Promise<void> {
  const before = await listUnixProcesses();
  const pids = collectDescendantPids([rootPid], before.childrenByParent);
  for (let index = pids.length - 1; index >= 0; index -= 1) {
    killPid(pids[index]!, 'SIGTERM');
  }

  let alive = pids;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    alive = alive.filter((pid) => isProcessAlive(pid, { onProbeError: 'dead' }));
    if (alive.length === 0) return;
    await sleep(25);
  }

  // Skip PIDs that exited or were recycled during grace, then walk descendants from every
  // survivor so children spawned by a reparented process are also SIGKILLed.
  const after = await listUnixProcesses();
  const remaining = selectRemainingUnixPids({ alive, before, after });
  for (let index = remaining.length - 1; index >= 0; index -= 1) {
    killPid(remaining[index]!, 'SIGKILL');
  }
}

async function killWindowsProcessTree(rootPid: number): Promise<void> {
  try {
    await execFileAsync('taskkill', ['/PID', String(rootPid), '/T', '/F'], {
      windowsHide: true,
    });
  } catch (error: unknown) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error
        ? String((error as { stderr?: unknown }).stderr ?? '')
        : '';
    const message = error instanceof Error ? error.message : String(error);
    const combined = `${message}\n${stderr}`;
    if (/not found|no running instance|ne existe pas|introuvable/i.test(combined)) {
      return;
    }
    // taskkill can fail to terminate some descendants while the root exits (SEA/agent trees).
    if (!isProcessAlive(rootPid)) {
      return;
    }
    throw error;
  }
}

/**
 * Kill a process and its descendants.
 * `graceMs` default 0 → immediate SIGKILL / taskkill /T /F.
 * When `graceMs > 0` (Unix), SIGTERM first, then SIGKILL after the grace window.
 */
export async function killProcessTree(input: {
  pid: number;
  graceMs?: number;
}): Promise<Success<void> | Failure<string>> {
  const { pid, graceMs = 0 } = input;
  if (!Number.isInteger(pid) || pid <= 0) {
    return failure(`Invalid pid: ${pid}`);
  }

  try {
    if (process.platform === 'win32') {
      await killWindowsProcessTree(pid);
    } else if (graceMs > 0) {
      await killUnixProcessTreeWithGrace(pid, graceMs);
    } else {
      await killUnixProcessTreeImmediate(pid);
    }
    return success(undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure(`Could not kill process tree for pid ${pid}: ${message}`);
  }
}
