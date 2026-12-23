# Requirements: Followup CLI commands and kit helper (`followup-commands`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **32** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-api` |
| **Packages** | `@lumpcode/cli` (primary: `commands/followup-list`, `commands/followup-close`, `commands/index.ts`, `main.ts`), `@lumpcode/recipes` (`src/kit/listFollowups`, `src/kit/index.ts`), `lumpcode` (`cli-meta`, re-exports recipes automatically). `@lumpcode/core` stays unchanged |

Implements umbrella decision 18 (CLI commands and recipe kit reader) from [../../requirements.md](../../requirements.md) and keeps [../../../../keep/coordinator-lump/pattern.md](../../../../keep/coordinator-lump/pattern.md) buildable.

## Problem statement and motivation

Operators need a way to inspect active, dormant, and closing followups on a worker and close any followup explicitly (especially runs that pushed nothing, such as coordinator lumps, or pushed followups the operator wants to end early). Coordinator lumps also need a way inside `contexts` to check whether a followup already exists for `(lump, context)` without coupling `@lumpcode/recipes` to the CLI's internal `~/.lumpcode/workers/` record layout.

## Goals

1. Add `lumpcode followup-list` with `--lump`, `--context`, and `--json`, matching `session-list` conventions.
2. Add `lumpcode followup-close <id>` with `--force` and `--json`: wait up to 30 s on a live host, run cleanup inline when no host is live, and allow `--force` to skip handlers and SIGKILL immediately.
3. Add `listFollowups` to `@lumpcode/recipes` kit (re-exported by `lumpcode`), calling `lumpcode followup-list --json` via `execBinary` without reading registry files directly.

## Non-goals

- Launching or relaunching dead followup hosts from `followup-list` (only the project supervisor relaunches dead hosts).
- Filtering or closing followups across multiple projects in one command.
- Dashboard UI for followups (deferred to `dashboard-v2`).

## User stories / use cases

- As an operator, I run `lumpcode followup-list --lump backlog` to see every followup's id, contexts, pushed branch, host state (`live`, `dead`, `dormant`, `closing`), and start time.
- As an operator, I run `lumpcode followup-close le-abc123` to cleanly close a followup (running its `onClose` handlers, freeing its sessions and worktree, and deleting its record), or pass `--force` when a stuck listener refuses to exit.
- As a coordinator lump author, I call `await listFollowups({ projectRoot, lumpName: 'coordinator', contextName: umbrella })` inside `contexts` to know whether a coordinator followup is still registered.

## Proposed behavior and UX

### `lumpcode followup-list`

- **Usage**: `lumpcode followup-list [--lump <name>] [--context <name>] [--json] [--verbose]`
- Validates project root (`validateCurrentLumpProjectRoot`) and resolves `projectName` (`getProjectName`).
- Reads records via `openFollowupRegistry` (canonical owner; command never reads `followups/` files directly).
- Filters:
  - `--lump <name>`: keeps records with `record.lumpName === name`.
  - `--context <name>`: keeps records where `record.contexts.some((c) => c.context.name === name)`.
- Computes `hostLive` via `isOwnerProcessLive(record.owner)` (false when `owner` is absent).
- Sorts by `startedAt` ascending, then `id` ascending.
- **Human output**:
  - Empty: `['No followups.']`.
  - Table with padded columns (matching `formatSessionTable` in `session-list`):
    `ID`, `LUMP`, `CONTEXTS` (comma-separated context names), `BRANCH` (`record.workBranch` when `pushed`, else `—`), `HOST` (`closing` if `closeRequest` set, else `live` if `hostLive`, else `dormant` if `dormant` set, else `dead`), `STARTED` (`YYYY-MM-DD HH:mm` local time).
- **`--json` envelope (`data`)**: `ListedFollowup[]`:

```ts
export type ListedFollowup = {
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  workBranch: string;
  pushed: boolean;
  /** Present only when `pushed` is true. */
  branch?: string;
  contexts: Array<{ name: string; pushed: boolean }>;
  hostLive: boolean;
  dormant: boolean;
  closing: boolean;
  startedAt: string;
  workspacePath: string;
};
```

### `lumpcode followup-close <id>`

- **Usage**: `lumpcode followup-close <id> [--force] [--json] [--verbose]`
- Validates project root and resolves `projectName`.
- Reads `record = await registry.read(id)`; if absent, returns `commandFailure('Followup "<id>" not found.')` (exit code 1).
- **Default mode (no `--force`)**:
  1. Calls `requestFollowupClose({ globalConfigFolderPath, projectName, id, reason: 'closed', logger })` (writes `closeRequest` atomically and sends `SIGUSR1` if `record.owner` is live).
  2. **If a host was live**: polls `registry.read(id)` every 100 ms up to `FOLLOWUP_CLOSE_WAIT_MS` (`30_000` ms, injectable for tests):
     - Record disappears -> return `success` with `{ id, status: 'closed' }` and message `Closed followup "<id>".`.
     - Host dies before timeout while record still exists -> fall through to inline dead-host cleanup below.
     - Still live after 30 s -> return `success` with `{ id, status: 'closing' }` and message `Close requested for followup "<id>"; host is still finishing cleanup. Pass --force to stop immediately.`.
  3. **If no host is live**: invokes `runFollowupHost` directly with `detached: false` (the single lifecycle executor owned by `followupHost`, acquiring `locks/followupHosts/<id>/` so it can never race `superviseFollowups`, and returning `FollowupHostOutcome` without calling `process.exit`).
     - If `runFollowupHost` returns `'closed'` or `'absent'`: return `success` with `{ id, status: 'closed' }`.
     - If `runFollowupHost` returns `'busy'` (the supervisor spawned a detached host right as `closeRequest` was written): enter the 30 s wait loop above so the command waits for that host and accurately returns `'closed'` or `'closing'`.
     - Because `closeRequest` is already persisted on the record, `runFollowupHost` loads current config (falling back to `workspacePath/.lumpcode` if `origin/<discoveryBranch>` is gone, or skipping handlers with a warning if config cannot load / has no `followup`), runs `onClose({ reason: 'closed' })` when available, releases any discovery slot before cleanup, and runs `closeFollowupCleanup` (deleting workspace-scoped context sessions, worktree, local branch, tracked calls, and record).
- **`--force` mode**:
  1. Calls `forceCloseFollowup` (owned by `followupHost`): writes `closeRequest`, SIGKILLs live host (`-owner.pid` only when `owner.detached === true`, and always `owner.pid`, re-checking `pid + startId`), kills `record.calls` via `killTrackedCalls`, acquires `locks/followupHosts/<id>/` (preventing `superviseFollowups` from spawning a concurrent host), and runs `closeFollowupCleanup` **skipping `onClose` handlers** (delete workspace-scoped context sessions, remove worktree and local branch, remove record last).
  2. Returns `success` with `{ id, status: 'forcedClosed' }` and message `Force-closed followup "<id>".`.
- **`--json` envelope (`data`)**: `{ id: string; status: 'closed' | 'closing' | 'forcedClosed' }`.

### Recipe kit helper: `listFollowups` (`packages/recipes/src/kit/listFollowups/main.ts`)

Single canonical kit helper for reading registered followups from lump configs (`contexts` or `followup`). Exported from `@lumpcode/recipes` (`src/kit/index.ts`) and therefore from `lumpcode`.

```ts
export type ListedFollowup = {
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  workBranch: string;
  pushed: boolean;
  branch?: string;
  contexts: Array<{ name: string; pushed: boolean }>;
  hostLive: boolean;
  dormant: boolean;
  closing: boolean;
  startedAt: string;
  workspacePath: string;
};

export type ListFollowupsInput = {
  projectRoot: string;
  lumpName?: string;
  contextName?: string;
  /** Override CLI binary path/name (default `'lumpcode'`). */
  lumpcodeBin?: string;
};

export async function listFollowups(input: ListFollowupsInput): Promise<ListedFollowup[]>;
```

- Invokes `execBinary` with `lumpcodeBin ?? 'lumpcode'` and args `['followup-list', '--json', ...optional --lump / --context]` with `cwd: projectRoot`.
- Parses stdout JSON envelope emitted by `addCommand` / `cliLog` on exit code `0`: `{ messages: string[]; data: ListedFollowup[] }` (note: CLI `--json` stdout has no `success` field; failures exit non-zero and write `{ messages: string[] }` to stderr). Validates `Array.isArray(parsed.data)` and returns `parsed.data`.
- Throws an `Error` with stderr/messages on non-zero exit or unparseable/invalid JSON.
- Must never read `~/.lumpcode/workers/` files directly.

## Technical approach

1. **`packages/apps/cli/src/consts.ts`**: add `FOLLOWUP_CLOSE_WAIT_MS = 30_000`.
2. **`packages/apps/cli/src/commands/followup-list/main.ts`** (new) and **`packages/apps/cli/src/commands/followup-close/main.ts`** (new): implement both commands using Commander + Zod (`baseCommandOptionsSchema`), matching `session-list` and `session-delete`. `followup-close` delegates all dead-host and `--force` close execution to `runFollowupHost` and `forceCloseFollowup` in `followupHost` (no duplicate close or cleanup logic in the command handler).
3. **`packages/apps/cli/src/commands/index.ts`** and **`packages/apps/cli/src/main.ts`**: register `followupList` and `followupClose` with `{ projectRoot, localConfigFolderPath, globalConfigFolderPath }`.
4. **`packages/recipes/src/kit/listFollowups/main.ts`** (new) and **`packages/recipes/src/kit/index.ts`**: implement and export `listFollowups` and `ListedFollowup`.

## Testing strategy

- **Unit (`packages/apps/cli`)**:
  - `followup-list`: empty list message, table formatting (`live`/`dead`/`dormant`/`closing`, `—` for unpushed branch), `--lump` and `--context` filters, `--json` envelope shape.
  - `followup-close`: unknown id returns failure.
- **Integration with real git fixtures and real detached hosts in `os.tmpdir()` (`packages/apps/cli`)**:
  - `followup-close <id>` against a live host: signals `SIGUSR1`, waits until `onClose({ reason: 'closed' })` runs, sessions/worktree/record are removed, and returns `status: 'closed'`.
  - `followup-close <id>` when live host hangs past short test wait timeout: returns `status: 'closing'`; re-running with `--force` SIGKILLs the host, skips `onClose`, removes worktree/sessions/record, and returns `status: 'forcedClosed'`.
  - `followup-close <id>` with no live host: runs `runFollowupHost` inline (`detached: false`), outputs `--json` cleanly without premature `process.exit`, enters the 30 s wait loop if `runFollowupHost` returns `'busy'`, loads current config for `onClose` handlers when available, and cleans up without handlers when the record is dormant or `origin/<discoveryBranch>` is gone.
- **Unit/Integration (`packages/recipes`)**:
  - `listFollowups`: invokes a fake executable returning the real CLI `--json` envelope `{ messages: string[], data: ListedFollowup[] }` on exit `0` (and `{ messages: string[] }` on stderr with exit `1`), forwards `--lump` and `--context`, returns typed `ListedFollowup[]`, and throws on non-zero exit or invalid JSON; plus an integration check asserting the parsed shape matches `followup-list`'s actual `cliLog` output.

## Acceptance criteria

- `lumpcode followup-list` lists registered followups with `--lump`, `--context`, and `--json`, never launching dead hosts and never reading `followups/` outside `followupRegistry`.
- `lumpcode followup-close <id>` closes live followups via `SIGUSR1` (waiting up to 30 s), closes dead/dormant followups inline (running handlers when config loads, else cleaning up without handlers), and supports `--force` to SIGKILL and clean up immediately without handlers.
- `listFollowups` is exported from `@lumpcode/recipes` and `lumpcode`, shells out to `followup-list --json` via `execBinary`, and never reads `~/.lumpcode/workers/` directly.
- Coordinator-lump `contexts` can check whether a followup exists for `(lumpName, contextName)` using `listFollowups`.
