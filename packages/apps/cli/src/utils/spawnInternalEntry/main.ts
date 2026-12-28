import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import * as path from 'node:path';

import type { BranchDiscoveryInput, BranchInspectInput } from '../../types/BranchDiscovery';
import type { SessionRecord } from '../sessionRegistry';

/** Set on a child process to run an internal entry instead of a command. */
export const INTERNAL_ENTRY_ENV = 'LUMPCODE_INTERNAL_ENTRY';

/**
 * Tests only, never documented: the orchestrator's tick and the supervisor's pass interval in
 * milliseconds (default 30 s each), so the worker E2E suites do not wait 30 s per round.
 */
export const TEST_WORKER_INTERVAL_ENV = 'LUMPCODE_TEST_WORKER_INTERVAL_MS';

export type InternalEntryName = 'executor' | 'branch-discovery' | 'orchestrator' | 'supervisor' | 'session-deletion' | 'followup-host';

/** Prefix of the one stdout line that carries a branch discovery child's JSON result. */
export const BRANCH_DISCOVERY_RESULT_PREFIX = 'LUMPCODE_BRANCH_DISCOVERY_RESULT ';
/** The stdout line a branch discovery child writes once its slot is in place: its read (user code) starts. */
export const BRANCH_DISCOVERY_READING_LINE = 'LUMPCODE_BRANCH_DISCOVERY_READING';
/** How long a signalled branch discovery child gets to stop its move and free its slot (its refreshCommand is killed with a grace). */
export const BRANCH_DISCOVERY_ABORT_GRACE_MS = 45_000;

/** Input of the `branch-discovery` entry: a branch discovery, or a dedicated-mode inspection read. */
export type BranchDiscoveryEntryInput = {
  /** The main worktree. */
  projectRoot: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
  slotWaitTimeoutMs?: number;
  verbose?: boolean;
  /**
     * Once the read starts, how long before the child exits on its own. Its parent stops a read
     * sooner; this covers a parent gone mid-read (restart, crash), so the slot is never held for good.
     */
  readDeadlineMs?: number;
} & ({ kind: 'discover'; discovery: BranchDiscoveryInput } | { kind: 'inspect'; inspect: BranchInspectInput });

export type ExecutorEntryInput = {
  lumpExecutionId: string;
  /** The main worktree. */
  projectRoot: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
  verbose?: boolean;
};

export type OrchestratorEntryInput = {
  /** The main worktree. */
  projectRoot: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
  verbose?: boolean;
};

/** Input of the `supervisor` entry; everything else is in `state.json`. */
export type SupervisorEntryInput = {
  /** The main worktree. */
  projectRoot: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
};

/** Input of the `session-deletion` entry: the records the sweep took from the registry. */
export type SessionDeletionEntryInput = {
  records: SessionRecord[];
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
};

/** Input of the `followup-host` entry: the followup to run; everything else is in its record. */
export type FollowupHostEntryInput = {
  followupId: string;
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  verbose?: boolean;
};

/**
 * Starts an internal entry in a child: the same Node binary and CLI bundle
 * (`process.argv[1]`, or `entryScript`), `LUMPCODE_INTERNAL_ENTRY=<entry>`, the input as JSON on
 * stdin. `detached` puts it in its own process group so it outlives its parent; `logPath`
 * receives its stdout and stderr.
 */
export function spawnInternalEntry(input: {
  entry: InternalEntryName;
  input: unknown;
  detached?: boolean;
  logPath?: string;
  cwd?: string;
  /** The CLI bundle to re-run. Default: this process's script. */
  entryScript?: string;
  env?: NodeJS.ProcessEnv;
  /** Pipe stdout and stderr to the parent (branch discovery reads its result there). */
  pipeOutput?: boolean;
}): ChildProcess {
  const entryScript = input.entryScript ?? process.argv[1];
  if (!entryScript) throw new Error('spawnInternalEntry: no CLI bundle to re-run');
  let output: 'ignore' | 'inherit' | 'pipe' | number = input.pipeOutput ? 'pipe' : input.detached ? 'ignore' : 'inherit';
  if (input.logPath) {
    mkdirSync(path.dirname(input.logPath), { recursive: true });
    output = openSync(input.logPath, 'a');
  }
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [entryScript], {
      cwd: input.cwd ?? process.cwd(),
      env: { ...(input.env ?? process.env), [INTERNAL_ENTRY_ENV]: input.entry },
      detached: input.detached ?? false,
      stdio: ['pipe', output, output],
      windowsHide: true,
    });
  } finally {
    // The child holds its own copy of the log fd: the parent's, never closed, leaked one per spawn.
    if (typeof output === 'number') closeSync(output);
  }
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(JSON.stringify(input.input));
  if (input.detached) child.unref();
  return child;
}
