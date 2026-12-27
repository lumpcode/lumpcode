# Requirements: Worker agent provider health

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **46** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `worker-git-health` |
| **Packages** | `@lumpcode/cli` (primary: `AgentCommandModule.checkHealth`, 7 shipped presets, `agent-health` internal entry, branch discovery command reporting, orchestrator scheduling & transition logging, docs), `@lumpcode/cli-types`, `@lumpcode/cli-utils`, `lumpcode` (type re-exports). `@lumpcode/core`, `@lumpcode/recipes`, and `@lumpcode/dashboard` stay unchanged (dashboard already renders `health.agents` from `worker-git-health`) |

## Problem statement and motivation

When an agent CLI's authentication expires on a worker VM (such as an OAuth login timing out in Claude Code), every executor run and followup prompt fails with `exit 1`. Because those failures only appear inside individual transcripts or verbose executor failure strings, operators watching `worker-status` or the worker dashboard see a healthy-looking worker until they SSH in and inspect logs.

Health checks must never spend tokens or send test LLM prompts (no `claude -p 'hello'`), must keep the orchestrator free of user code, and must stay strictly report-only.

## Goals

- Add an optional zero-token `checkHealth` hook to `AgentCommandModule` (exported through `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `lumpcode`).
- Implement zero-token `checkHealth` on all seven shipped presets (`claude-code`, `codex`, `copilot`, `opencode`, `grok`, `antigravity`, `deepseek-harness`).
- Auto-discover which agent command tags a worker should probe from enabled lumps' branch discovery results plus the project/local default command, without adding a manual config list.
- Run probes in a short-lived isolated child process (`agent-health` internal entry) on startup, every 5 minutes, and immediately after an executor fails, writing results into `WorkerHealthStatus.agents` with transition-only `[orchestrator:health]` logging.

## Non-goals

- Sending LLM prompts or spending tokens during health checks.
- Blocking or pausing scheduling/execution when an agent provider check reports `error` or `unknown` (report and log only).
- Adding a manual `healthCheckCommands` list in `project.json` or `local.json`.
- Statically analyzing workflow bodies for dynamic secondary `agent.session('other')` calls or probing inline `AgentCommandModule` objects not addressable by a command tag.
- Changing `@lumpcode/dashboard` layout (already rendered by `worker-git-health`).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `AgentCommandModule` (`@lumpcode/cli`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, `lumpcode`) | Optional `checkHealth?: (input: AgentHealthCheckInput) => Promise<AgentHealthCheckResult>` | Uniform zero-token health contract for shipped presets and custom `.lumpcode/commands/<name>` modules. |
| `DiscoveredLine` (`BranchDiscovery.ts`) | Optional `agentCommand?: string` | Reports each enabled lump's resolved string command tag to the orchestrator without loading user code in the orchestrator. |
| `internalEntry` | `'agent-health'` internal entry | Runs command module `checkHealth` calls out-of-process so the orchestrator never imports user code or caches stale ESM modules. |

### 1. `AgentCommandModule.checkHealth` contract

```ts
export type AgentHealthCheckInput = {
  /** Project root or discovery slot path for custom modules that read local files; presets ignore it. */
  workspacePath: WorkspacePath;
  /** Aborted on probe timeout (15 s) or worker shutdown. */
  signal: AbortSignal;
};

export type AgentHealthCheckResult =
  | { status: 'ok'; detail?: string }
  | { status: 'error'; message: string }
  | { status: 'unknown'; message?: string };

// Optional export on AgentCommandModule<Options>:
checkHealth?: (input: AgentHealthCheckInput) => Promise<AgentHealthCheckResult>;
```

- Why three states instead of boolean:
  - Preset X's CLI has no zero-token auth-status subcommand (only `--version`).
  - If binary-only reported `ok`, the dashboard would lie when auth is broken.
  - If binary-only reported `error`, the dashboard would cry wolf on a working preset.
  - So `unknown` keeps `ok` honest while still catching a missing binary as `error`.
- Timeout and throw handling (owned by the probe runner, never left to each module):
  - Each `checkHealth` call runs with a **15 s** timeout (`AbortSignal`).
  - Any thrown exception, timeout, or invalid return shape converts to `{ status: 'error', message }`, never crashing the probe child or orchestrator.
  - A custom `.lumpcode/commands/<name>` module that omits `checkHealth` yields `{ status: 'unknown', message: 'command module exports no checkHealth' }`.

### 2. Shipped presets behavior (strictly zero-token)

Every shipped preset in `packages/apps/cli/src/presets/commands/` exports `checkHealth` (plain ESM using Node builtins + `./utils/`, no `@lumpcode/core`, matching preset rules):

- **`claude-code`:** Runs `claude auth status` (respecting `signal`, stdin ignored):
  - Binary missing (`ENOENT`) -> `{ status: 'error', message: 'claude binary not found on PATH' }`.
  - Parses JSON output: `loggedIn === true` -> `{ status: 'ok', detail }` (e.g. `authMethod`, plus `expires <loginExpiresAt>` when non-null); `loggedIn === false` -> `{ status: 'error', message: 'not logged in; run `claude auth login` or set CLAUDE_CODE_OAUTH_TOKEN' }`.
  - Non-zero exit or unparseable output -> `{ status: 'error', message }` (trimmed stderr/stdout).
- **`codex`:** Checks `codex` binary + zero-token auth check (`codex login status`, or `OPENAI_API_KEY` env var if binary is executable and `codex login status` reports API-key/logged-in) -> `ok` or `error`.
- **`copilot`, `opencode`, `grok`, `antigravity` (`agy`), `deepseek-harness` (`dsh`):**
  - During implementation, verify whether the CLI provides a reliable zero-token auth-status subcommand (for example `opencode auth list`, `agy auth status`, `gh auth status` / `GITHUB_TOKEN` for `copilot`).
  - Where a reliable zero-token auth check exists, return `ok` or `error` with an actionable message.
  - Where the CLI has no zero-token auth check, verify the binary is executable on `PATH` (`--version` or equivalent): return `{ status: 'error', message: '<binary> binary not found on PATH' }` if missing, or `{ status: 'unknown', message: 'binary ok; CLI has no zero-token auth check' }` if present.
- Hard invariant across all 7 presets: `checkHealth` **never** invokes an inference/prompt command (`-p`, `exec`, `run`, `headless`, etc.) and spends zero tokens.

### 3. Discovering which commands to probe

To avoid extra config while covering projects where `project.json` and `local.json` omit `command` (such as this repo, where a shared template sets `agent.command` per lump):

- **Branch discovery reporting:** When `discoverBranch` loads an enabled lump's config, record its resolved string command tag (after `applyLumpConfigDefaults`, omitting inline `AgentCommandModule` objects) on `DiscoveredLine.agentCommand`.
- **Target command set (owned by the orchestrator):** Union of:
  1. Distinct `agentCommand` tags from the latest `DiscoveredLine`s across watched branches (dropping commands no longer used by any discovered lump when a branch updates).
  2. Configured default command from `local.json` -> `project.json`, or `'claude-code'` (the coded default) when no `agentCommand` has been discovered yet.
- Sort target commands alphabetically so `health.agents` ordering is deterministic.

### 4. Isolated probe child, cadence, and status integration

- **Internal entry (`LUMPCODE_INTERNAL_ENTRY=agent-health`):**
  - Spawned by the orchestrator (same pattern as `branch-discovery` and `session-deletion`) with JSON input `{ projectRoot, globalConfigFolderPath, commands: string[], discoveryBranch?: string }`.
  - Calls `ensurePresetCommandsInstalled`, resolves each command via `getCommandPath` (using a discovery slot at `origin/<discoveryBranch>` when a command resolves to project `.lumpcode/commands/`, falling back to `projectRoot` if unavailable; presets and global `~/.lumpcode/commands/` need no slot), runs `checkHealth` with a 15 s per-command timeout, and prints a prefixed JSON result line to stdout.
  - Exits cleanly when done; orchestrator never imports user code.
- **Cadence:**
  - Runs on startup (after the first tick, using the default command immediately, and again as soon as discovery reveals any new command tag not yet probed) and every **5 minutes** (`AGENT_HEALTH_PROBE_INTERVAL_MS = 5 * 60_000`).
  - **Early re-probe:** When `orchestratorDispatcher` observes an executor finishing with `status: 'failed'`, mark agent probes due so the orchestrator re-runs them promptly (catching an auth expiry that tripped mid-interval without latching generic task failures as auth errors).
  - Never overlap two `agent-health` children; skip if one is already running and abort on orchestrator stop `signal`.
- **Status & logging (reusing `worker-git-health`):**
  - Merge results into `WorkerHealthStatus.agents` (`AgentHealthStatus`: `command`, `status`, `checkedAt`, preserving `lastOkAt`, plus `detail` or `message`).
  - Transition-only logging via `WorkerHealthTracker` under `[orchestrator:health]`:
    - `INFO`: `agent <command>: ok` (with `detail` when present) on first check or recovery.
    - `WARN`: `agent <command>: error (<message>)` on failure or changed error message.
    - `INFO`: `agent <command>: unknown (<message>)` on first check or transition to `unknown`.
  - `readWorkerStatus`, `worker-status`, `status.notes`, and `@lumpcode/dashboard` already render `health.agents` from `worker-git-health`.

## Technical approach

- **Public types:** Add `AgentHealthCheckInput`, `AgentHealthCheckResult`, and optional `checkHealth` to `packages/apps/cli/src/types/AgentCommandModule.ts`; re-export the two new types from `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `lumpcode`. Ensure `rejectCommandLifecycleExports` continues to allow `checkHealth`.
- **Presets:** Add `checkHealth` to all 7 files in `packages/apps/cli/src/presets/commands/` and shared probe helpers (e.g. `execFileIgnoreStdin` + timeout/signal handling) under `packages/apps/cli/src/presets/commands/utils/`.
- **Discovery reporting:** Add optional `agentCommand?: string` to `DiscoveredLine` (`packages/apps/cli/src/types/BranchDiscovery.ts`) and populate it in `packages/apps/cli/src/utils/discoverBranch/`.
- **Probe runner & internal entry:** Add `packages/apps/cli/src/utils/probeAgentHealth/` (canonical owner of command-module health execution, timeout, and error normalization) and wire `'agent-health'` in `packages/apps/cli/src/utils/internalEntry/` (plus `spawnAgentHealthProbe` with a test seam on `RunOrchestratorInput`, matching `runBranchDiscovery`).
- **Orchestrator wiring:** Extend `WorkerHealthTracker` (`utils/workerHealth`) to track discovered command tags, 5-minute + new-command + post-failure re-probe scheduling, `health.agents` updates, and transition logging in `runOrchestrator`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Type tests (`@lumpcode/cli-types`, `@lumpcode/cli-utils`):** Verify `defineCommandModule` and `AgentCommandModule` accept optional `checkHealth` with typed `AgentHealthCheckInput` / `AgentHealthCheckResult`.
- **Unit (`@lumpcode/cli` presets):**
  - `claude-code` `checkHealth`: logged-in JSON (`ok` + detail), `loggedIn: false` (`error`), missing binary (`error`), non-zero/malformed output (`error`), timeout/abort (`error`).
  - Unit tests for the remaining 6 presets covering auth-ok, auth-error, missing binary (`error`), and binary-only (`unknown`) paths using fixture binaries/stubs, verifying zero prompt args are ever passed.
  - `probeAgentHealth/unit.test.ts`: custom module with `checkHealth`, custom module omitting `checkHealth` (`unknown`), throwing module (`error`), hung module aborted at timeout (`error`).
  - `workerHealth/unit.test.ts`: target-command union & pruning, 5-minute cadence, immediate probe on newly discovered tag, immediate re-probe on executor `'failed'`, non-overlapping child guard, and transition-only logging.
- **Integration (`@lumpcode/cli`):**
  - `discoverBranch` populates `DiscoveredLine.agentCommand` for string tags and omits it for inline modules.
  - `runOrchestrator/integration.test.ts`: runs injected/real `agent-health` probe, populates `status/orchestrator.json` `health.agents`, emits `status.notes` + `worker-status` output on `error`, and flips back to `ok` without restarting the worker once the probe recovers.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`):** Bundle test spawning the real `LUMPCODE_INTERNAL_ENTRY=agent-health` child against a fixture custom `.lumpcode/commands/` module and verifying `worker-status --json` reports `health.agents`.

## Docs updates

- `packages/apps/cli/DOCS/author/agents.md`: document optional `checkHealth` on `AgentCommandModule` and what each shipped preset checks (explicitly noting zero LLM tokens).
- `packages/apps/cli/DOCS/config/types.md`: add `AgentHealthCheckInput`, `AgentHealthCheckResult`, and `checkHealth` to `AgentCommandModule`.
- `packages/apps/cli/DOCS/operate/worker.md`: document agent provider health checks alongside Git health checks (auto-discovered commands, 5-min cadence, report-only).

## Acceptance criteria

- `AgentCommandModule` accepts optional `checkHealth`, typed and re-exported via `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `lumpcode`.
- All seven shipped presets export `checkHealth` without ever executing an LLM prompt; `claude-code` catches `"loggedIn": false` from `claude auth status` as `error` and reports `ok` once logged back in.
- A worker with no `command` in `project.json`/`local.json` still discovers and probes the command tags used by its enabled lumps (and drops removed ones), via the isolated `agent-health` child process so the orchestrator never loads user code.
- Failing agent health appears in `[orchestrator:health]` (once per transition), `status/orchestrator.json`, `status.notes`, `worker-status`, and the dashboard Health card, and clears automatically on the next successful probe without blocking scheduling.
- `npm run build`, `npm run check-types`, `npm run lint`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass.
