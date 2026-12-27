# Requirements: Worker Git health

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **45** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (primary: orchestrator git probes, status schema, transition logging, `readWorkerStatus`, `worker-status`, docs), `@lumpcode/dashboard` (Health card and `DashboardStatus` types). `@lumpcode/core` and `@lumpcode/recipes` stay unchanged |

## Problem statement and motivation

When a worker loses remote git access (unreachable host, expired HTTPS token, revoked or read-only SSH key), `orchestratorTick` only logs a `warn` on `ls-remote` and keeps the last SHAs. On public repositories or with read-only deploy keys, `ls-remote` keeps succeeding until an executor spends minutes running an agent and fails at `git push`. Operators watching `worker-status` or the worker dashboard see no indication that Git is broken.

This item introduces the shared worker `health` status model (ready for agent provider checks in `worker-agent-health`), transition logging, and active Git read/write probes.

## Goals

- Surface Git read and write connectivity in `status/orchestrator.json`, `worker.log`, `worker-status` (text and `--json`), and the worker dashboard.
- Detect both read outages (every 30 s tick via existing `ls-remote`) and write outages (on startup and every 5 min via a zero-mutation `git push --dry-run` probe, plus early re-probes after discovery or executor failures).
- Keep probes strictly report-only so a probe failure never pauses scheduling or execution.
- Establish the shared `WorkerHealthStatus` container so `worker-agent-health` plugs directly into the same status shape, `notes` alert path, and Health UI card.

## Non-goals

- Pausing ticks, skipping planning, or blocking executor dispatch when Git health is `error` (report and log only).
- Running health probes on foreground `lumpcode run`.
- Implementing agent provider health checks (handled in `worker-agent-health`; this item keeps `health.agents` as an empty array `[]` and renders it when present).
- Writing to `status/orchestrator.json` from executors or discovery children (the orchestrator stays the single writer).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `OrchestratorStatus` / `WorkerStatus` / `DashboardStatus` | Optional `health?: WorkerHealthStatus` | Backward-compatible `version: 1` container for Git and agent provider health without adding a second status file. |
| `@lumpcode/cli` util | `probeGitWriteAccess` and `WorkerHealthTracker` (`utils/workerHealth`) | Single canonical owner for the zero-mutation write probe and transition-only health logging. |
| `worker-status` & `@lumpcode/dashboard` | `Health` section / card (right after `Processes`) + `status.notes` error alert | Immediate operator visibility of connectivity without scrolling or reading transcripts. |

### 1. Shared health status schema

```ts
export type HealthStatus = 'ok' | 'error' | 'unknown';

export type GitProbeStatus = {
  status: 'ok' | 'error';
  checkedAt: string;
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

export type WorkerHealthStatus = {
  git?: GitHealthStatus;
  agents: AgentHealthStatus[];
};
```

- `OrchestratorStatus` (`packages/apps/cli/src/utils/orchestratorStatus/main.ts`) gains optional `health?: WorkerHealthStatus` and `setHealth(health: WorkerHealthStatus): Promise<void>`.
- `WorkerStatus` (`packages/apps/cli/src/utils/readWorkerStatus/main.ts`) and `DashboardStatus` (`packages/apps/dashboard/src/types.ts`) forward `health?: WorkerHealthStatus` (omitted when absent in older `orchestrator.json` files).
- `lastOkAt` preserves the last successful probe timestamp across subsequent `error` results so operators see when connectivity stopped working.

### 2. Git read and write probes

To catch read-only tokens and expired push credentials on public repos without mutating any remote ref or false-positiving on concurrent branch pushes:

- **Read probe:** Every orchestrator tick records the outcome of its existing `git ls-remote --heads origin` call into `health.git.read` (`ok` or `error` with stderr message). No extra network call.
- **Write probe (`probeGitWriteAccess`):** Runs `git push --dry-run origin :refs/heads/__lumpcode_access_probe__` (via `runGitCommand`, `GIT_TERMINAL_PROMPT=0`, 60 s timeout, respecting the orchestrator stop `signal`):
  - **Ok:** exit code `0`, OR non-zero exit whose stderr indicates the probe ref does not exist on the remote (e.g. `remote ref does not exist` / `unable to delete`). That proves `git-receive-pack` authenticated write access without touching any ref.
  - **Error:** timeout or any other failure (unreachable host, auth failure, permission denied, read-only token/key), preserving a concise trimmed stderr message.
- **Cadence:**
  - Runs on the first orchestrator tick (startup) and at most once every **5 minutes** (`GIT_WRITE_PROBE_INTERVAL_MS = 5 * 60_000`) thereafter, only when the tick's `ls-remote` succeeded (if `ls-remote` already failed, skip the write probe for that tick).
  - When `ls-remote` recovers (`error -> ok`), run the write probe on that same tick regardless of the 5-minute timer.
- **Early re-probe without false positives:**
  - Executor A fails `git push` with `[rejected] (non-fast-forward)` because another branch moved.
  - If raw executor errors overwrote `health.git.write`, the dashboard would falsely show Git `error`.
  - Instead, when `orchestratorDispatcher` observes an executor finishing with `status: 'failed'`, or `orchestratorPlanner` observes a `BranchMoveFailure` at `stage: 'fetch'`, the orchestrator marks the write probe due immediately so the next tick (or an immediate trigger) runs `probeGitWriteAccess` instead of waiting up to 5 minutes.
  - When `orchestratorDispatcher` observes an executor finishing with `status: 'pushed'`, it records a fresh write `ok` (`checkedAt` and `lastOkAt` set to `result.pushedAt` or now) and resets the 5-minute write-probe timer.

### 3. Transition-only logging (`worker.log`)

To keep `worker.log` readable while surfacing outages immediately:

- Log under process tag `orchestrator:health`.
- Emit a log line only on the first recorded result for a check, whenever its `status` changes (`ok <-> error <-> unknown`), or when an `error` message changes:
  - `INFO`: `git: ok (read + write)` (or recovery from `error`).
  - `WARN`: `git read check failed: <error>` or `git write check failed: <error>`.
- Stay silent on unchanged ticks/probes.

### 4. `worker-status` and dashboard UX

- **Top alert in `status.notes`** (`readWorkerStatus`):
  - When `health?.git?.status === 'error'`, append a one-line note after `WORKER_SHOULD_RUN_MESSAGE` (if present): `git <read|write> check failed: <error>`.
  - When any entry in `health?.agents` has `status === 'error'`, append one note per failing agent: `agent <command> check failed: <message>` (so `worker-agent-health` needs no duplicate `notes` wiring).
- **`worker-status` (text):** Add a `Health` section right after `Processes` (before `Capacity`):
  - When `health?.git` is absent: `  git: not checked yet`.
  - When present: `  git: <status> (read <ok|error> <checkedAt>, write <ok|error|not checked> <checkedAt>)` plus error and `last ok <lastOkAt>` when failing.
  - Render each entry in `health.agents` below `git` when non-empty (same format: `  agent <command>: <status> ...`).
- **Worker dashboard (`@lumpcode/dashboard`):**
  - Top `notes` block renders the Git/agent error notes automatically at the top of the page.
  - Add a `Health` card (`renderHealth`) right after `Processes`:
    - Lists Git (`ok` / `error` / `unknown` / `not checked yet`) with read + write timestamps, and error + `last ok` when failing.
    - Lists each entry in `health.agents` (when non-empty) with its status, `detail` or `message`, `checkedAt`, and `lastOkAt` when failing.
  - Works with the worker stopped by showing the last recorded health from `status/orchestrator.json`.

## Technical approach

- **Canonical owner:** `packages/apps/cli/src/utils/workerHealth/` (`probeGitWriteAccess` + `WorkerHealthTracker` state/transition logger + `deriveGitHealthStatus`). No other module builds the dry-run probe command or writes `health` directly.
- **`packages/apps/cli/src/utils/orchestratorStatus/main.ts`:** Add `HealthStatus`, `GitProbeStatus`, `GitHealthStatus`, `AgentHealthStatus`, `WorkerHealthStatus`, optional `health` on `OrchestratorStatus`, and `setHealth` on `OrchestratorStatusHandle`.
- **`packages/apps/cli/src/utils/orchestratorTick/main.ts` & `runOrchestrator/main.ts`:** Wire `WorkerHealthTracker` into `runOrchestrator` so `runOrchestratorTick` records `ls-remote` results and runs `probeGitWriteAccess` on cadence / early-trigger; allow tests to inject the write probe and interval.
- **`packages/apps/cli/src/utils/orchestratorDispatcher/main.ts` & `orchestratorPlanner/branchDiscovery.ts`:** Expose lightweight callbacks (`onExecutionDone` reading `done/<id>.json` in dispatcher; `onFetchFailure` on `stage: 'fetch'` in planner) to notify the orchestrator's `WorkerHealthTracker` (refresh write-ok on `'pushed'`, request immediate write re-probe on `'failed'` or fetch failure).
- **`packages/apps/cli/src/utils/readWorkerStatus/main.ts` & `commands/worker-status/main.ts`:** Forward `health`, populate `notes` for `error` entries, and format the `Health` section.
- **`packages/apps/dashboard/src/types.ts` & `page.ts`:** Add `health?` to `DashboardStatus` and render the `Health` card right after `Processes`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/cli`):**
  - `workerHealth/unit.test.ts`: `probeGitWriteAccess` output parsing (`exit 0`, `remote ref does not exist`, auth/permission/network error, timeout), `deriveGitHealthStatus`, 5-minute cadence + recovery re-probe + early-trigger behavior, and transition-only logging (first check, `ok -> error`, `error -> error` same vs. different message, `error -> ok`).
  - `readWorkerStatus/unit.test.ts` & `commands/worker-status/unit.test.ts`: `health` forwarding, `notes` ordering (after `WORKER_SHOULD_RUN_MESSAGE`), and `Health` section formatting (checked, failing with `lastOkAt`, unchecked).
- **Unit (`@lumpcode/dashboard`):**
  - `page.unit.test.ts`: renders `Health` card after `Processes` for `ok`, `error` (with `lastOkAt` and top `notes` alert), `unknown`, absent `health`, and populated `agents`.
- **Integration (`@lumpcode/cli`):**
  - Real bare-repo integration test for `probeGitWriteAccess` verifying write-ok on a writable remote without creating/deleting any ref, and write-error against a read-only/broken remote.
  - `runOrchestrator/integration.test.ts`: verifies `status/orchestrator.json` records Git health on startup, stays report-only when Git write fails (scheduling still runs), refreshes write-ok on `'pushed'`, and triggers an early write re-probe after executor failure.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`):** Verify `worker-status --json` includes `health.git` on a running worker.

## Docs updates

- `packages/apps/cli/DOCS/reference/commands.md`: mention the `Health` section in `worker-status` and `dashboard`.
- `packages/apps/cli/DOCS/operate/worker.md` (or the worker operation doc): explain the Git read/write health checks (report-only, 30 s read / 5 min dry-run write probe) and `[orchestrator:health]` transition logs.

## Acceptance criteria

- On a healthy worker, `status/orchestrator.json`, `lumpcode worker-status` (text and `--json`), and the dashboard `Health` card show `git: ok` with `read` and `write` timestamps, and `[orchestrator:health]` logs once on startup without repeating on subsequent unchanged ticks.
- When `origin` becomes unreachable or rejects write access (e.g. read-only remote), `health.git.status` flips to `error`, `lastOkAt` preserves the last good timestamp, a `WARN` is logged once, a top alert appears in `status.notes`, and worker ticks/dispatch continue unblocked.
- `probeGitWriteAccess` never creates, updates, or deletes any ref on the remote.
- An executor push failure triggers an immediate write re-probe rather than latching raw push stderr; a clean `'pushed'` execution refreshes `write.lastOkAt` and resets the 5-minute write-probe timer.
- Only `utils/workerHealth` owns the Git dry-run probe and transition logging, and only the orchestrator writes `status/orchestrator.json`.
- `npm run build`, `npm run check-types`, `npm run lint`, unit/integration tests (`@lumpcode/cli`, `@lumpcode/dashboard`), and `npm run test:e2e:ci -w=@lumpcode/cli` pass.
