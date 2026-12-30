import type { GroupCron } from '../../types/GroupConfig';
import { writeJsonFile } from '../writeJsonFile';

export type OrchestratorSlotStatus = {
  /** 0 = the main worktree. */
  index: number;
  branch?: string;
  /** `lumpcode-refreshed`. */
  refreshedSha?: string;
  lastReadAt?: string;
  /** A branch discovery child holds its lock. */
  held: boolean;
  lastMoveError?: { branch: string; at: string; error: string };
};

export type OrchestratorGroupStatus = {
  id: string;
  discoveryBranch: string;
  /** Set when synthesized because no group files (and no legacy daemons) exist on any watched branch. */
  implicit?: true;
  /** Normalized: default every 5 minutes, UTC. */
  cron: Required<GroupCron>;
  nextFireAt?: string;
  lastFiredAt?: string;
  state: 'ok' | 'disabled' | 'invalidFile' | 'duplicateId';
  error?: string;
};

export type HealthStatus = 'ok' | 'error' | 'unknown';

/** One Git check (the tick's `ls-remote`, or the dry-run push write probe). */
export type GitProbeStatus = {
  status: 'ok' | 'error';
  checkedAt: string;
  /** Kept across later `error` results: when the check last succeeded. */
  lastOkAt?: string;
  error?: string;
};

export type GitHealthStatus = {
  /** `error` if read or write failed; `ok` when both succeeded; `unknown` until both have run. */
  status: HealthStatus;
  read?: GitProbeStatus;
  write?: GitProbeStatus;
};

export type AgentHealthStatus = {
  command: string;
  status: HealthStatus;
  checkedAt: string;
  lastOkAt?: string;
  detail?: string;
  message?: string;
};

/** Report-only connectivity checks of the worker; never blocks scheduling. */
export type WorkerHealthStatus = {
  git?: GitHealthStatus;
  agents: AgentHealthStatus[];
};

/** `status/orchestrator.json`: written by the orchestrator alone, read by `worker-status` and the dashboard. */
export type OrchestratorStatus = {
  version: 1;
  updatedAt: string;
  /** `primaryBranches`, expanded. */
  watchedBranches: Array<{ branch: string; remoteSha?: string }>;
  /** The discovery worktree pool. */
  discoveryWorktreeSlots: OrchestratorSlotStatus[];
  groups: OrchestratorGroupStatus[];
  health?: WorkerHealthStatus;
};

export type OrchestratorStatusHandle = {
  get(): OrchestratorStatus;
  setBranches(branches: OrchestratorStatus['watchedBranches']): Promise<void>;
  /** Patches one slot (created when new); fields left out keep their value. */
  setSlot(slot: Partial<OrchestratorSlotStatus> & { index: number }): Promise<void>;
  setGroups(groups: OrchestratorGroupStatus[]): Promise<void>;
  setHealth(health: WorkerHealthStatus): Promise<void>;
  /** Rewrites the whole file now. */
  write(): Promise<void>;
};

/**
 * The orchestrator's one in-memory `OrchestratorStatus`: the tick and the
 * planner patch their part and every patch rewrites the whole file (temp file, then rename),
 * one write at a time, so a reader never sees a half-written file nor an older state last.
 */
export function createOrchestratorStatus(input: { filePath: string; now?: () => Date }): OrchestratorStatusHandle {
  const now = input.now ?? (() => new Date());
  let state: OrchestratorStatus = { version: 1, updatedAt: now().toISOString(), watchedBranches: [], discoveryWorktreeSlots: [], groups: [] };
  let chain: Promise<void> = Promise.resolve();

  const write = () => {
    state = { ...state, updatedAt: now().toISOString() };
    const snapshot = structuredClone(state);
    chain = chain.then(async () => {
      const written = await writeJsonFile({ filePath: input.filePath, data: snapshot, pretty: true, trailingNewline: true, mkdir: true });
      if (!written.success) throw new Error(written.data);
    });
    // One failed write must not block the next ones; the caller still sees its own error.
    const mine = chain;
    chain = chain.catch(() => undefined);
    return mine;
  };

  return {
    get: () => structuredClone(state),
    setBranches(branches) {
      state = { ...state, watchedBranches: branches.map((branch) => ({ ...branch })) };
      return write();
    },
    setSlot(slot) {
      const slots = state.discoveryWorktreeSlots.filter((existing) => existing.index !== slot.index);
      const previous = state.discoveryWorktreeSlots.find((existing) => existing.index === slot.index) ?? { index: slot.index, held: false };
      slots.push({ ...previous, ...slot });
      state = { ...state, discoveryWorktreeSlots: slots.sort((a, b) => a.index - b.index) };
      return write();
    },
    setGroups(groups) {
      state = { ...state, groups: groups.map((group) => ({ ...group, cron: { ...group.cron } })) };
      return write();
    },
    setHealth(health) {
      state = { ...state, health: structuredClone(health) };
      return write();
    },
    write,
  };
}
