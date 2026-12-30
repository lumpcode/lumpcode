type DashboardProcess = { up: boolean; pid?: number; cliVersion?: string };

type DashboardHealthStatus = 'ok' | 'error' | 'unknown';

type DashboardGitProbe = { status: 'ok' | 'error'; checkedAt: string; lastOkAt?: string; error?: string };

type DashboardHealth = {
  git?: { status: DashboardHealthStatus; read?: DashboardGitProbe; write?: DashboardGitProbe };
  agents: Array<{ command: string; status: DashboardHealthStatus; checkedAt: string; lastOkAt?: string; detail?: string; message?: string }>;
};

type DashboardLumpExecution = {
  id: string;
  lumpName: string;
  contextNames: string[];
  discoveryBranch: string;
  branch: string;
  origin: 'worker' | 'run';
  groupId?: string;
  position?: number;
  pid?: number;
  ownerAlive?: boolean;
  orphan?: true;
  startedAt?: string;
};

/**
 * The `lumpcode worker-status --json` shape the page renders (the CLI's `WorkerStatus`, which
 * must stay assignable to it): processes, capacity, groups, watched branches, discovery
 * worktree slots, Git and agent health, and both queues.
 */
export type DashboardStatus = {
  projectName: string;
  state: 'running' | 'draining' | 'stopped' | 'shouldRunButDoesNot';
  notes: string[];
  processes: { supervisor: DashboardProcess; orchestrator: DashboardProcess };
  capacity: { running: number; queued: number; maxParallelRun: number; runLumpExecutions: number };
  groups: Array<{
    id: string;
    discoveryBranch: string;
    implicit?: true;
    cron: { expression: string; timezone: string };
    state: string;
    nextFireAt?: string;
    lastFiredAt?: string;
    error?: string;
  }>;
  watchedBranches: Array<{ branch: string; remoteSha?: string }>;
  discoveryWorktreeSlots: Array<{
    index: number;
    branch?: string;
    refreshedSha?: string;
    held: boolean;
    lastMoveError?: { branch: string; at: string; error: string };
  }>;
  health?: DashboardHealth;
  dueQueue: {
    queued: Array<{ id: string; groupId: string; lumpName: string; dueAt: string; position?: number }>;
    running: Array<{ id: string; groupId: string; lumpName: string; dueAt: string; pid?: number }>;
  };
  executionQueue: { queued: DashboardLumpExecution[]; running: DashboardLumpExecution[] };
};

export type DashboardView = {
  /** ISO-8601 UTC of the last successful status read. Absent until then. */
  fetchedAt?: string;
  /** Message of the latest failed read. Absent when the latest read succeeded. */
  readError?: string;
  /** Last successful status. Absent until the first success. */
  status?: DashboardStatus;
};

export type DashboardReadResult =
  | { ok: true; status: DashboardStatus }
  | { ok: false; message: string };

export type StartDashboardServerInput = {
  port: number;
  bind: string;
  readStatus: () => Promise<DashboardReadResult>;
};
