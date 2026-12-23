# Requirements: Followup CLI commands and kit helper (`followup-commands`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **32** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-api` |
| **Packages** | `@lumpcode/cli` (primary: `commands/followup-list`, `commands/followup-close`, `commands/index.ts`, `main.ts`), `@lumpcode/recipes` (`src/kit/listFollowups`, `src/kit/index.ts`), `lumpcode` (`cli-meta`, re-exports recipes automatically). `@lumpcode/core` stays unchanged |

Implements umbrella decision 18 (CLI commands and recipe kit reader) from [../../requirements.md](../../requirements.md) and keeps [../../../../keep/coordinator-lump/pattern.md](../../../../keep/coordinator-lump/pattern.md) buildable.

## Problem statement and motivation

Operators need commands to inspect registered followups and close any followup explicitly (especially unpushed followups such as coordinator lumps, or hung hosts). Coordinator lumps also need a way inside `contexts` to check whether a followup already exists for `(lump, context)` without coupling `@lumpcode/recipes` to the CLI's internal `~/.lumpcode/workers/` record layout.

## Goals

1. Add `lumpcode followup-list` (`--lump`, `--context`, `--json`), matching `session-list` conventions.
2. Add `lumpcode followup-close <id>` (`--force`, `--json`), reusing `runFollowupHost` and `forceCloseFollowup` from `followupHost` with no duplicate cleanup code.
3. Export `listFollowups` from `@lumpcode/recipes` kit (and `lumpcode`), invoking `lumpcode followup-list --json` via `execBinary` and parsing the real CLI JSON envelope.

## Non-goals

- Launching or relaunching dead followup hosts from `followup-list`.
- Listing or closing followups across multiple projects in one command.
- Dashboard UI for followups (deferred to `dashboard-v2`).

## Proposed behavior and UX

### `lumpcode followup-list`

Lets operators and scripts inspect active, dormant, dead, and closing followups without spawning anything.

- **Usage**: `lumpcode followup-list [--lump <name>] [--context <name>] [--json] [--verbose]`
- Validates project root (`validateCurrentLumpProjectRoot`) and resolves `projectName` (`getProjectName`).
- Reads records solely via `openFollowupRegistry`, filters by `lumpName` and `contexts.some(c => c.context.name === context)`, computes `hostLive` via `isOwnerProcessLive(record.owner)`, and sorts by `startedAt` ascending then `id`.
- **Human output**: empty -> `['No followups.']`; otherwise padded columns matching `formatSessionTable`:
  `ID`, `LUMP`, `CONTEXTS` (comma-separated), `BRANCH` (`record.workBranch` if `pushed`, else `—`), `HOST` (`closing` if `closeRequest`, else `live` if `hostLive`, else `dormant` if `dormant`, else `dead`), `STARTED` (`YYYY-MM-DD HH:mm` local time).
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

Closes a followup cleanly whether its host is live or dead, with `--force` as an escape hatch for hung listeners.

- **Usage**: `lumpcode followup-close <id> [--force] [--json] [--verbose]`
- Validates project root and `projectName`; missing record returns `commandFailure('Followup "<id>" not found.')` (exit code 1).
- **Default mode (no `--force`)**:
  1. Calls `requestFollowupClose({ globalConfigFolderPath, projectName, id, reason: 'closed', logger })`.
  2. **Live host wait loop** (polls `registry.read(id)` every 100 ms up to `FOLLOWUP_CLOSE_WAIT_MS = 30_000`, injectable):
     - Record gone -> `success` `{ id, status: 'closed' }` (`Closed followup "<id>".`).
     - Host dies before timeout while record still exists -> falls through to step 3.
     - Still live after 30 s -> `success` `{ id, status: 'closing' }` (`Close requested for followup "<id>"; host is still finishing cleanup. Pass --force to stop immediately.`).
  3. **No live host**: invokes `runFollowupHost({ ..., detached: false })` directly (acquires `locks/followupHosts/<id>/`, returns `FollowupHostOutcome` without calling `process.exit`):
     - `'closed' | 'absent'` -> `success` `{ id, status: 'closed' }`.
     - `'busy'` -> enters the 30 s wait loop in step 2 (handles the race where `superviseFollowups` spawned a detached host right as `closeRequest` was written).
- **`--force` mode**: calls `forceCloseFollowup` (writes `closeRequest`, SIGKILLs live host using `-owner.pid` only when `owner.detached === true` and always `owner.pid`, kills `record.calls`, acquires `locks/followupHosts/<id>/`, runs `closeFollowupCleanup` skipping `onClose` handlers) and returns `success` `{ id, status: 'forcedClosed' }` (`Force-closed followup "<id>".`).
- **`--json` envelope (`data`)**: `{ id: string; status: 'closed' | 'closing' | 'forcedClosed' }`.

Dead-host race trace (why `followup-close` handles `'busy'` from `runFollowupHost`):
- Followup host for `id` is dead when operator runs `followup-close <id>`
- Then `followup-close` writes `closeRequest`, and `superviseFollowups` spawns a detached host that wins `locks/followupHosts/<id>/`
- Then inline `runFollowupHost({ detached: false })` returns `'busy'`
- So `followup-close` enters the 30 s wait loop instead of falsely reporting `'closed'`

### Recipe kit helper: `listFollowups` (`packages/recipes/src/kit/listFollowups/main.ts`)

Lets lump `contexts` check registered followups without reading `~/.lumpcode/workers/` files directly. Exported from `@lumpcode/recipes` (`src/kit/index.ts`) and `lumpcode`.

```ts
export type ListFollowupsInput = {
  projectRoot: string;
  lumpName?: string;
  contextName?: string;
  /** Override CLI binary path/name (default `'lumpcode'`). */
  lumpcodeBin?: string;
};

export async function listFollowups(input: ListFollowupsInput): Promise<ListedFollowup[]>;
```

- Runs `execBinary` with `lumpcodeBin ?? 'lumpcode'` and args `['followup-list', '--json', ...optional --lump / --context]` (`cwd: projectRoot`).
- Parses stdout emitted by `addCommand` / `cliLog` on exit `0`: `{ messages: string[]; data: ListedFollowup[] }` (note: CLI `--json` stdout has no `success` field; failures exit non-zero and write `{ messages: string[] }` to stderr). Validates `Array.isArray(parsed.data)` and returns `parsed.data`.
- Throws `Error` with stderr/messages on non-zero exit or invalid JSON.

## Technical approach

1. **`packages/apps/cli/src/consts.ts`**: add `FOLLOWUP_CLOSE_WAIT_MS = 30_000`.
2. **`packages/apps/cli/src/commands/followup-list/main.ts`** and **`commands/followup-close/main.ts`** (new): implement both commands using Commander + Zod (`baseCommandOptionsSchema`). `followup-close` delegates all close execution to `requestFollowupClose`, `runFollowupHost`, and `forceCloseFollowup` in `followupHost`.
3. **`packages/apps/cli/src/commands/index.ts`** and **`packages/apps/cli/src/main.ts`**: register `followupList` and `followupClose`.
4. **`packages/recipes/src/kit/listFollowups/main.ts`** (new) and **`packages/recipes/src/kit/index.ts`**: implement and export `listFollowups` and `ListedFollowup`.

## Testing strategy

- **Unit (`packages/apps/cli`)**:
  - `followup-list`: empty message, table formatting (`live`/`dead`/`dormant`/`closing`, `—` for unpushed), `--lump` and `--context` filters, `--json` envelope.
  - `followup-close`: unknown id fails cleanly.
- **Integration with real git fixtures and detached hosts in `os.tmpdir()` (`packages/apps/cli`)**:
  - `followup-close <id>` on live host: signals `SIGUSR1`, waits until `onClose({ reason: 'closed' })` and cleanup finish, returns `'closed'`.
  - Hung live host past short test wait timeout: returns `'closing'`; re-running with `--force` SIGKILLs host, skips `onClose`, removes worktree/sessions/record, returns `'forcedClosed'`.
  - Dead/dormant host: runs `runFollowupHost({ detached: false })` inline, emits `--json` cleanly without premature `process.exit`, enters wait loop on `'busy'`, runs `onClose` when config loads, and cleans up without handlers when dormant or `origin/<discoveryBranch>` is gone.
- **Unit/Integration (`packages/recipes`)**:
  - `listFollowups`: exercises fake executable returning the real CLI `--json` envelope `{ messages, data }` on exit `0` (and `{ messages }` on stderr with exit `1`), forwards `--lump`/`--context`, throws on non-zero exit or invalid JSON; plus integration check matching `followup-list`'s actual `cliLog` output.

## Acceptance criteria

- `lumpcode followup-list` lists registered followups with `--lump`, `--context`, and `--json`, never spawning hosts and reading solely through `followupRegistry`.
- `lumpcode followup-close <id>` closes live hosts via `SIGUSR1` (30 s wait), dead/dormant hosts via inline `runFollowupHost({ detached: false })` (entering the wait loop on `'busy'`), and `--force` via `forceCloseFollowup` (skipping handlers).
- `listFollowups` is exported from `@lumpcode/recipes` and `lumpcode`, parses the real `{ messages, data }` `--json` envelope via `execBinary`, and never reads `~/.lumpcode/workers/` directly.
- No duplicate cleanup or close logic exists in `commands/followup-close/main.ts`.
