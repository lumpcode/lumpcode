# Types: Orchestration re-architecture

Every interface the umbrella introduces, with where each file lives and who writes it. Decisions are in `requirements.md`; this file wins on field names and paths.

Conventions:

- Dates are ISO-8601 strings in UTC.
- Every file Lumpcode writes on the worker carries `version: 1`, so a later CLI can read or refuse an older format after `npm i -g lumpcode` (open question on version skew).
- Files are written atomically: a temp file in the same folder, then a rename.
- `<project>` is `projectName` from `project.json`.

## Committed in the repo

### Group file

`.lumpcode/groups/<id>.{json,yml,yaml}`. The id is the file stem, `[a-zA-Z0-9_-]+`. Written by people, read by the tick with `git show <sha>:<path>` (decision 13). Editors use `$schema` `https://lumpcode.com/schemas/groupConfig.schema.json`; the CLI validates with Zod and skips an invalid file (reported by `worker-status`).

```ts
interface GroupConfig {
  $schema?: string;
  discoveryBranch: string;            // exact, no glob; must equal the branch the file is read from
  include?: string[];                 // lump-name globs; omitted = every lump
  exclude?: string[];                 // lump-name globs
  weights?: Record<string, number>;   // exact lump names, integers 1 to 10; a missing lump weighs 1 (4a: one cycle per fire)
  cron?: string;                      // one cron expression; omitted = the group never fires
  timezone?: string;                  // IANA name for `cron`; omitted = UTC
  disabled?: boolean;
}
```

### Lump API addition: `trigger`

Added to today's context sourcing inputs (this umbrella lands before `lean-api`); `lean-api` keeps it in `ContextsInput`.

```ts
interface GetContextListFnInput {     // @lumpcode/core, input of getContextListFn
  // ...today's fields: codeBasePaths, lumpVariables
  trigger: 'cron' | 'run';            // 'webhook' and its payload: keep/webhook-trigger
}
// ContextMatchFn's input (cli) gains the same field: { codeBasePath, codeBasePaths, lumpVariables, discoveryBranch, trigger }
```

## Worker folder: `~/.lumpcode/workers/<project>/`

```
state.json                 WorkerState         start / stop / restart
locks/<process>/           (lock files)        each long-lived process (workspaceFileLock protocol, 1a)
groups/<id>.cron.json      GroupCronState      tick only
locks/planner/             (lock files)        planner code: orchestrator or `lumpcode run` (released before `run` executes)
status/orchestrator.json   OrchestratorStatus  the orchestrator alone (one writer); read by worker-status and dashboard
locks/discovery/<slot>/    (lock files)        branch discovery children (the orchestrator's or `lumpcode run`'s): move, then read
queues/due/                DueItemFile
queues/execution/          LumpExecutionFile
worker.log                 (text)              long-lived processes and executors' operational lines, `[<process>]` prefix
```

```ts
interface WorkerState {
  version: 1;
  desired: 'running' | 'stopped';     // a command relaunches a dead supervisor only when 'running'
  projectRoot: string;                // the main worktree
  maxParallelRun?: number;            // from `start --maxParallelRun`; overrides local.json
  verbose?: boolean;                  // from `start --verbose`; passed to every process, executors included
  startedAt: string;
  cliVersion: string;
}

type LongLivedProcess = 'supervisor' | 'orchestrator';   // the dispatcher is a loop of the orchestrator (decision 9)

// Lock files (locks/<process>/, locks/planner/, locks/discovery/<slot>/): today's workspaceFileLock
// protocol. Name: <pid>.<startId>.<token>.lock, created with 'wx', a fresh random
// token per attempt. Liveness is read from the name (pid alive, same start id), never from content.
// Content, for display only:
interface LockFileContent {
  version: 1;
  startedAt: string;
  cliVersion: string;
  lumpExecutionId?: string;
}

// Cleanup data of a running executor: in its own `running/` file (LumpExecutionFile.leftovers), no other file.
interface ExecutorLeftovers {
  worktreePath: string;               // removed by killRunLeftovers only if its lock reason still names the LumpExecution
  calls: Array<{ pgid: number; startId: string } | { scope: string }>;  // agent and shell calls in progress
}
// The executor keeps the list in memory and is its file's only writer (the owner in the file name): each
// change (add an entry when a call starts, remove it when the call ends) goes through one in-process queue
// and FileQueue.update rewrites the whole running/ file (temp file, rename); never read back to be modified.
// A crash between spawning a call and recording it can leak that call's group (a small window).
// killRunLeftovers (6a), for a LumpExecution whose owner is dead, kills each listed call whose start id still
// matches (never a reused pid); then, under the git lock, it removes the worktree at worktreePath
// (`git worktree remove -f -f`: the second -f overrides the lock) only if its lock reason still names the
// LumpExecution. It changes no queue file (orphan recovery completes it afterwards). Never called with the git
// lock held; resumable: tolerates calls already dead and a worktree already removed.

interface GroupCronState {            // groups/<id>.cron.json
  version: 1;
  lastFiredAt: string;                // the last cron occurrence fired (scheduled time, not write time)
}
```

### Discovery-worktree lock

`locks/discovery/<slot>/`, one per pool slot (slot 0 = the main worktree): today's exclusive `workspaceFileLock` (decision 5a), taken by a branch discovery child (the orchestrator's or a `lumpcode run`'s) for its move and its read.

- Slots are never removed: a slot whose branch is gone from the remote is reused by the next `ensureDiscoveryWorktreeLatest` (least recently used, lock free). Its private git dir holds `lumpcode-refreshed` (`{ branch, sha }`, written at the end of a successful refresh) and `lumpcode-last-read` (time of the last read, for the least-recently-used choice).

## Transcripts

`<main worktree>/.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<lumpExecutionId>.*` (today's folder, gitignored; the file is named by LumpExecution instead of by tick stamp). Written by the executor unless `writeTranscripts` is `false` (as today); not a git mutation, so no git lock. `transcript --execution <id>` opens it; `--list` sorts LumpExecutions by `createdAt`.

## Orchestrator status

```ts
// One in-memory state in the orchestrator; the tick and the planner update their part, and one
// function writes the whole file (temp file, rename) on every change: branch discovery child start and end, end of a tick,
// end of a batch.
interface OrchestratorStatus {         // status/orchestrator.json
  version: 1;
  updatedAt: string;
  branches: Array<{                   // the branches the tick watches
    branch: string;
    remoteSha?: string;                // last ls-remote
  }>;
  slots: Array<{                       // the discovery worktree pool (decision 5)
    slot: number;                      // 0 = the main worktree
    branch?: string;
    refreshedSha?: string;             // lumpcode-refreshed
    lastReadAt?: string;
    held: boolean;                     // a branch discovery child holds its lock (the orchestrator's or a run's)
    lastMoveError?: { branch: string; at: string; error: string };
  }>;
  groups: Array<{
    id: string;
    branch: string;
    cron?: string;
    nextFireAt?: string;
    lastFiredAt?: string;
    state: 'ok' | 'disabled' | 'invalidFile' | 'duplicateId';
    error?: string;
  }>;
}
```

## Child processes of the orchestrator

```ts
// Branch discovery child (the planner's or `lumpcode run`'s): takes a slot's lock itself (ensureDiscoveryWorktreeLatest),
// moves it to the latest sha if behind (it resolves the target itself, ls-remote under the lock), then reads.
interface BranchDiscoveryInput {
  branch: string;
  lumps: Array<{ lumpName: string; triggers: Array<'cron' | 'run'> }>;
}
// The same child also serves inspection commands in dedicated mode (decision 7): lump-plan, lump-status,
// context-status send an inspection input (branch, lumpName, what to read) and get that read back;
// its exact shape is left to independent-run.
type BranchDiscoveryResult =
  | { ok: false; branch: string; stage: 'fetch' | 'reset' | 'envFiles' | 'refresh' | 'timeout'; error: string }   // failed move
  | BranchDiscoveryLines;
interface BranchDiscoveryLines {
  ok: true;
  branch: string;
  sha: string;
  moved: boolean;
  lines: Array<{
    lumpName: string;
    trigger: 'cron' | 'run';
    baseBranch: string;
    contexts: Array<{ name: string; priority: number; dependsOnContexts: string[] }>;  // toDo, dependencies finished
    error?: string;                    // config or contexts failed: the line is skipped
  }>;
}
```

The executor's step 3 runs with cwd = its execution worktree, `.lumpcode/worktrees/lump/<lump>/<branchSuffix>/`.

## Config additions

```ts
// project.json and local.json (local wins): globs of ignored worker files copied from the main worktree into every other worktree Lumpcode creates (5c)
interface ProjectConfig { /* ... */ envFiles?: string[] }   // read with git show origin/<primary> on a worker (5)
interface LocalConfig   { /* ... */ envFiles?: string[]; maxDiscoveryWorktrees?: number }   // pool size, main worktree included; default maxParallelRun, minimum 1 (5)
// workspaceStrategy: removed; a value gives a warning and is ignored (decision 17)
```

## Queues

Both queues use `FileQueue<T>` (decision 2) and the same three folders:

```
queued/<id>.json                       waiting; always reserves its contexts
running/<id>.<pid>.<startId>.json      claimed; the owner is in the name (one atomic rename)
done/<id>.json                         finished; trimmed by logRetention
```

A `running/` file whose owner (pid and start id) is not alive is an orphan (decision 10); the planner recovers orphans under its lock before it excludes, so every file it then sees reserves (decision 6).

```ts
interface QueueOwner { pid: number; startId: string }

interface FileQueue<T extends { id: string }, R> {
  enqueue(item: T): Promise<void>;                      // temp file, rename to queued/<id>.json
  enqueueClaimed(item: T, owner: QueueOwner): Promise<void>;  // temp file, rename straight to running/<id>.<pid>.<startId>.json (lumpcode run)
  claim(id: string, owner: QueueOwner): Promise<boolean>;     // rename queued/ -> running/; false = taken or cancelled
  requeue(id: string, item: T): Promise<void>;          // write queued/<id>.json first, then unlink running/ (a crash leaves both: queued wins)
  complete(id: string, result: R): Promise<void>;       // write done/<id>.json, then unlink running/ (a crash leaves both: done wins)
  cancelQueued(id: string, result: R): Promise<boolean>;      // rename queued/ -> done/ first (no executor can claim after), then write the result
  list(folder: 'queued' | 'running' | 'done'): Promise<Array<{ item: T & { result?: R }; owner?: QueueOwner }>>;
  watch(onChange: () => void): () => void;              // fs.watch plus a periodic re-read
  update(id: string, owner: QueueOwner, item: T): Promise<void>;     // the owner only: temp file, rename over its running/ file
  recoverOrphans(policy: (item: T, owner: QueueOwner) => Promise<{ requeue: true } | { result: R }>): Promise<void>;
  // skips an id already in done/ (a crash in complete), checks owners by pid and start id
}
```

Ids and start ids use `[A-Za-z0-9_-]` only; `firedAt` in a cron id is written `20261213T100000Z` (no `.` or `:`), so a `running/` name splits on its last two dots.

### Due queue: `queues/due/`

```ts
// One lump occurrence of a group's cycle (decisions 3, 4a). Only the orchestrator's tick writes due items;
// `lumpcode run` plans alone (decision 7). The planner serves them oldest first, in batches the size of the free capacity (4).
interface DueItem {
  version: 1;
  id: string;                         // cron-<group>-<firedAt as 20261213T100000Z>-<position>
  createdAt: string;
  trigger: 'cron';                    // 'webhook': keep/webhook-trigger
  dueAt: string;                      // the scheduled occurrence; batch order: dueAt, groupId, position
  groupId: string;
  lumpName: string;
  position: number;                   // place in the group's interleaved cycle
}

interface DueItemResult {
  status: 'planned' | 'nothingToDo' | 'cancelled' | 'orphaned';
  finishedAt: string;
  lumpExecutionId?: string;                 // set when planned
  message?: string;                   // nothingToDo: no free context, branch cap reached, or no ready line (4b)
}

type DueItemFile = DueItem & {
  result?: DueItemResult;             // set when the file moves to done/
};
```

Ids: derived from the occurrence, so the tick skips an occurrence whose ids already exist in any folder (a crash between writing the items and `lastFiredAt` does not fire twice). A group with items in `queued/` or `running/` does not fire (decision 3).

### Execution queue: `queues/execution/`

```ts
interface LumpExecution {
  version: 1;
  id: string;                         // `le-<random>`
  createdAt: string;
  dueItemId?: string;                 // the due item it fills; absent for `lumpcode run`
  trigger: 'cron' | 'run';            // the executor calls contexts with it (5b)
  groupId?: string;
  lumpName: string;
  discoveryBranch: string;
  initialDiscoverySha: string;        // trace: the sha the planner read
  baseBranch: string;
  contextNames: string[];             // reserved, in planned run order
  branchSuffix: string;               // the one context name, else id.slice(3, 11); branch lump/<lump>/<branchSuffix>,
                                      // worktree .lumpcode/worktrees/<branch>/ (decision 4)
}

interface LumpExecutionResult {
  status: 'pushed' | 'nothingToDo' | 'failed' | 'cancelled' | 'cancelledAfterPush' | 'orphaned';
  finishedAt: string;
  executionDiscoverySha?: string;     // the latest sha the executor loaded (5b)
  ranContexts?: string[];
  droppedContexts?: { name: string; reason: string }[];  // failed validation (5b)
  branch?: string;                    // lump/<lump>/<branchSuffix>
  pushedAt?: string;                  // branch counting (4) until the next ls-remote sees it
  message?: string;
}

type LumpExecutionFile = LumpExecution & {
  leftovers?: ExecutorLeftovers;      // written by the executor in running/ (6a); read by killRunLeftovers
  result?: LumpExecutionResult;             // set when the file moves to done/
};
```

## Git

```ts
// `git worktree lock --reason '<json>'` on an execution worktree: ownership only, never a reservation (decision 6)
interface WorktreeLockReason {
  pid: number;
  startId: string;
  lumpExecutionId: string;
}
```

| What | Name | Written by |
| --- | --- | --- |
| Discovery worktree (pool slot) | slot 0 = the main worktree; slots 1 to `maxDiscoveryWorktrees` − 1 at `.lumpcode/discovery/<n>/`, with `lumpcode-refreshed` (branch and sha of the last finished refresh) and `lumpcode-last-read` in its private git dir | `ensureDiscoveryWorktreeLatest`, called by every branch discovery child (5a) |
| Execution worktree | `.lumpcode/worktrees/<branch>/`, the branch's own name (`git worktree add --detach --lock --reason <json>` in one call, final from step 1) | Executor (5b) |
| Mirror ref (private fetch) | `refs/lumpcode/mirror/<pid>-<startId>/<branch>` | `refreshRemoteTrackingRefs`: tick, `run`, executor, slot move (5e, 5f); deleted by its transaction |
| Work branch | `lump/<lump>/<branchSuffix>` (fixed by the planner; one context: its name, else 8 characters of the LumpExecution id) | Executor |

The supervisor deletes mirror refs and worktrees whose owner is dead (5e, 6a).
