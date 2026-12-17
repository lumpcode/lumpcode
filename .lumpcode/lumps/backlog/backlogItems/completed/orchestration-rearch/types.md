# Types: Orchestration re-architecture

Every interface the umbrella introduces, with where each file lives and who writes it, in the order work flows: committed config, the worker folder, the queues, the planner, the branch discovery child, the executor, the status, git. Decisions are in `requirements.md` (terms in its Vocabulary); this file wins on field names and paths.

Conventions:

- Dates are ISO-8601 strings in UTC.
- Every file Lumpcode writes on the worker carries `version: 1`, so a later CLI can read or refuse an older format after `npm i -g lumpcode` (open question on version skew).
- Files are written atomically: a temp file in the same folder, then a rename.
- `<project>` is `projectName` from `project.json`.
- Ids and start ids use `[A-Za-z0-9_-]` only; a time inside an id is written `20261213T100000Z` (no `.` or `:`), so a `running/` file name splits on its last two dots.

## Committed in the repo

### Group file

`.lumpcode/groups/<id>.{json,yml,yaml}`. The id is the file stem, `[a-zA-Z0-9_-]+`. Written by people, read by the tick with `git show <sha>:<path>` (decision [13](requirements.md#d13)). Editors use `$schema` `https://lumpcode.com/schemas/groupConfig.schema.json`; the CLI validates with Zod and skips an invalid file (reported by `worker-status`).

```ts
interface GroupConfig {
  $schema?: string;
  discoveryBranch: string;            // exact, no glob; must equal the branch the file is read from
  include?: string[];                 // lump-name globs; omitted = every lump
  exclude?: string[];                 // lump-name globs
  weights?: Record<string, number>;   // exact lump names, integers 1 to 10; a missing lump weighs 1 (4a: its due items per cycle)
  cron?: string | GroupCron;          // a string is { expression } in UTC; omitted = every 5 minutes (*/5 * * * *)
  disabled?: boolean;                 // the way to stop a group from firing
}

interface GroupCron {
  expression: string;                 // one cron expression (two schedules = two groups)
  timezone?: string;                  // IANA name; omitted = UTC
}
```

### Lump API addition: `trigger`

Added to today's context sourcing inputs (this umbrella lands before `lean-api`); `lean-api` keeps it in `ContextsInput`.

```ts
type LumpTrigger = 'cron' | 'run';    // what asked for the work; 'webhook' and its payload: keep/webhook-trigger

interface GetContextListFnInput {     // @lumpcode/core, input of getContextListFn
  // ...today's fields: codeBasePaths, lumpVariables
  trigger: LumpTrigger;
}
// ContextMatchFn's input (cli) gains the same field: { codeBasePath, codeBasePaths, lumpVariables, discoveryBranch, trigger }
```

### Config additions

```ts
// project.json and local.json (local wins): globs of ignored worker files copied from the main worktree into every other worktree Lumpcode creates (5c)
interface ProjectConfig { /* ... */ envFiles?: string[] }   // read with git show origin/<primary> on a worker (5)
interface LocalConfig   { /* ... */ envFiles?: string[]; maxDiscoveryWorktrees?: number }   // size of the discovery worktree pool, main worktree included; default maxParallelRun, minimum 1 (5)
// workspaceStrategy: removed; a value gives a warning and is ignored (decision 17)
```

## Worker folder: `~/.lumpcode/workers/<project>/`

| Path | Content | Written by | Read by |
| --- | --- | --- | --- |
| `state.json` | `WorkerState` | `start`, `stop`, `restart` (and `setup` through `startWorker`) | the supervisor, the orchestrator at its start, the dispatcher (`desired`), `worker-status`, the warning of the other commands |
| `locks/supervisor/`, `locks/orchestrator/` | lock files | each long-lived process, one copy at a time ([1a](requirements.md#d1a)) | `worker-status`, the supervisor |
| `locks/contextReservation/` | lock files | planner code: the orchestrator's planner or a `lumpcode run`, one at a time (`run` releases it before it executes) | the orchestrator's planner or the `lumpcode run` that wants to plan next: it waits while the lock is held (decisions [4](requirements.md#d4), [7](requirements.md#d7)) |
| `locks/discoveryWorktreeSlots/<index>/` | lock files | a branch discovery child (the orchestrator's or `lumpcode run`'s), for its move and its read ([5a](requirements.md#d5a)) | the branch discovery child that wants the slot next: it waits while the lock is held; `worker-status` |
| `groups/<id>.cron.json` | `GroupCronState` | the tick only | the tick, `worker-status` |
| `queues/due/` | `DueItemFile` | the tick (new items); the planner (claim, complete), `cancel` and orphan recovery move them | the planner, `worker-status`, `cancel` |
| `queues/execution/` | `LumpExecutionFile` | the planner or `lumpcode run`; the executor updates its own `running/` file | the dispatcher, executors, the supervisor (leftovers), `worker-status`, `cancel` |
| `status/orchestrator.json` | `OrchestratorStatus` | the orchestrator alone | `worker-status`, the dashboard |
| `worker.log` | text, `[<process>]` prefix | long-lived processes and executors (operational lines) | `worker-log` |

```ts
interface WorkerState {
  version: 1;
  desired: 'running' | 'stopped';     // only start / restart launch the worker; other commands warn when 'running' and no supervisor
  projectRoot: string;                // the main worktree
  maxParallelRun?: number;            // from `start --maxParallelRun` (absent without it: local.json applies); kept by `restart`; read by the orchestrator at its start
  verbose?: boolean;                  // from `start --verbose`; passed to every process, executors included
  startedAt: string;
  cliVersion: string;
}

type LongLivedProcess = 'supervisor' | 'orchestrator';   // the tick, planner and dispatcher are loops of the orchestrator (decision 9)

// A live process, as every owner check reads it: the pid alone can be reused, the start id cannot.
// Used by queue file names (running/<id>.<pid>.<startId>.json), lock file names and WorktreeLockReason.
interface ProcessOwner {
  pid: number;
  startId: string;
}

// Lock files (locks/<process>/, locks/contextReservation/, locks/discoveryWorktreeSlots/<index>/): today's workspaceFileLock
// protocol. Name: <pid>.<startId>.<token>.lock, created with 'wx', a fresh random
// token per attempt. Liveness is read from the name (ProcessOwner alive), never from content.
// Content, for display only (worker-status), the same for every lock; nothing reads it to decide:
interface LockFileContent {
  version: 1;
  startedAt: string;
  cliVersion: string;
}

interface GroupCronState {            // groups/<id>.cron.json
  version: 1;
  lastFiredAt: string;                // the last cron occurrence fired (scheduled time, not write time)
}
```

## Locks and the races they prevent

Every lock below exists because two processes can do the same step at the same time. Each entry says what it protects and the race it prevents. **Lock order** (decision [5a](requirements.md#d5a)): context reservation lock, then discovery worktree slot lock, then git common-dir lock. A process takes them in that order and releases them in reverse, so no two processes wait on each other.

| Lock | Protects | Race without it |
| --- | --- | --- |
| **Process locks** `locks/supervisor/`, `locks/orchestrator/` (fail mode: a second copy exits) | One supervisor and one orchestrator per project | Two `lumpcode start` run together and start two orchestrators. Both ticks write the cycle of the same group, and both dispatchers start `maxParallelRun` executors: the worker runs twice its capacity. |
| **Context reservation lock** `locks/contextReservation/` (wait mode) | The step that reads which contexts are reserved and writes LumpExecutions: orphan recovery, exclusion, planning queues, fill and enqueue. Milliseconds; it never covers branch discovery, which runs before it under slot locks only | The orchestrator's planner and a `lumpcode run` started by hand both list the execution queue, both see context `api-users` free, and both enqueue a LumpExecution for it. They target the same work branch `lump/backlog/api-users` and the same execution worktree: one fails, or both run the agent on `api-users`. |
| **Discovery worktree slot lock** `locks/discoveryWorktreeSlots/<index>/` (wait mode) | One discovery worktree slot while a branch discovery child moves it and reads lumps in it | Child A loads lump configs in slot 1 for branch `dev`. Child B moves slot 1 to `feature/x` (`reset --hard`) at the same moment. A reads half of `feature/x`'s files as `dev`'s and plans contexts that do not exist on `dev`. |
| **Git common-dir lock** (exists today) | Every local mutation of the shared `.git`: `update-ref`, `worktree add` / `lock` / `remove`, `switch`, `reset`, commit, push | The tick fetched `origin/dev` at sha A; an executor then fetched it at a newer sha B and wrote B. The tick writes A last: `origin/dev` goes back in time and the next branch discovery reads an old tree. Under the lock, `refreshRemoteTrackingRefs` skips a ref changed since its first read. Without it, two concurrent `git worktree add` also fail on `.git` index and ref lock files. |
| **Execution worktree lock** (`git worktree lock --reason <WorktreeLockReason>`) | Ownership of one execution worktree: git will not prune or remove it, and cleanup checks the owner first | The supervisor sees `.lumpcode/worktrees/lump/backlog/api-users/` and removes it as stale while the executor that owns it is running the agent in it. With the lock, its reason names a live `ProcessOwner`, and the supervisor leaves it. |
| **Queue claim** (not a lock: one atomic rename `queued/` → `running/<id>.<pid>.<startId>.json`) | One owner per queue item | Two executors started for the same LumpExecution both run it. The rename succeeds for one of them only; the other gets `false` and exits. |

## Queues

Both queues use `FileQueue<T, R>` (decision [2](requirements.md#d2)) and the same three folders:

| Folder | File name | Meaning |
| --- | --- | --- |
| `queued/` | `<id>.json` | waiting; an execution file always reserves its contexts |
| `running/` | `<id>.<pid>.<startId>.json` | claimed; the owner is in the name (one atomic rename) |
| `done/` | `<id>.json` | finished, with its result; trimmed by `logRetention` |

A `running/` file whose owner is not alive is an **orphan** (decision [10](requirements.md#d10)); the planner recovers due-queue orphans before it takes a batch, and execution-queue orphans under the context reservation lock before it excludes, so every file it then sees reserves (decision [6](requirements.md#d6)).

```ts
interface FileQueue<T extends { id: string }, R> {
  enqueue(item: T): Promise<void>;                      // temp file, rename to queued/<id>.json
  enqueueClaimed(item: T, owner: ProcessOwner): Promise<void>;  // temp file, rename straight to running/<id>.<pid>.<startId>.json (lumpcode run)
  claim(id: string, owner: ProcessOwner): Promise<boolean>;     // rename queued/ -> running/; false = taken or cancelled
  requeue(id: string, item: T): Promise<void>;          // write queued/<id>.json first, then unlink running/ (a crash leaves both: queued wins)
  complete(id: string, result: R): Promise<void>;       // write done/<id>.json, then unlink running/ (a crash leaves both: done wins)
  cancelQueued(id: string, result: R): Promise<boolean>;      // rename queued/ -> done/ first (no executor can claim after), then write the result
  list(folder: 'queued' | 'running' | 'done'): Promise<Array<{ item: T & { result?: R }; owner?: ProcessOwner }>>;
  watch(onChange: () => void): () => void;              // fs.watch plus a periodic re-read
  update(id: string, owner: ProcessOwner, item: T): Promise<void>;     // the owner only: temp file, rename over its running/ file
  recoverOrphans(policy: (item: T, owner: ProcessOwner) => Promise<{ requeue: true } | { result: R }>): Promise<void>;
  // skips an id already in done/ (a crash in complete), checks owners by pid and start id
}
```

### Due queue: `queues/due/`

```ts
// One lump's turn in a group's cycle (decisions 3, 4a): "lump X of group G is due since dueAt". Not work yet:
// the planner turns it into one LumpExecution, or ends it nothingToDo. Only the orchestrator's tick writes due items;
// `lumpcode run` plans alone (decision 7). The planner serves them oldest first, in batches the size of the free capacity (4).
interface DueItem {
  version: 1;
  id: string;                         // cron-<group>-<dueAt as 20261213T100000Z>-<cyclePosition>
  createdAt: string;
  trigger: 'cron';                    // a LumpTrigger; 'webhook': keep/webhook-trigger
  dueAt: string;                      // the scheduled occurrence; batch order: dueAt, groupId, cyclePosition
  groupId: string;
  lumpName: string;
  cyclePosition: number;              // place in the group's interleaved cycle (weights 3 and 1: a0, a1, b2, a3)
}

interface DueItemResult {
  status: 'planned' | 'nothingToDo' | 'cancelled';   // an orphaned due item is re-queued, never completed as orphaned (10)
  finishedAt: string;
  lumpExecutionId?: string;           // set when planned
  message?: string;                   // nothingToDo: no free context, branch cap reached, or no ready line (4b); cancelled: by `cancel`, or group gone, disabled or no longer covering the lump (4)
}

type DueItemFile = DueItem & {
  result?: DueItemResult;             // set when the file moves to done/
};
```

Ids are derived from the occurrence, so the tick skips an occurrence whose ids already exist in any folder (a crash between writing the items and `lastFiredAt` does not fire twice). A group with cron items in `queued/` or `running/` does not fire (decision [3](requirements.md#d3)).

### Execution queue: `queues/execution/`

```ts
// A resolved unit of execution: one lump, one discovery branch, the contexts reserved for it (decision 4).
interface LumpExecution {
  version: 1;
  id: string;                         // `le-<random>`
  createdAt: string;
  dueItemId?: string;                 // the due item it fills; absent for `lumpcode run`
  trigger: LumpTrigger;               // the executor calls contexts with it (5b)
  groupId?: string;
  lumpName: string;
  discoveryBranch: string;
  plannedSha: string;                 // trace: the discovery branch sha the planner read
  baseBranch: string;
  contextNames: string[];             // reserved, in planned run order
  branchSuffix: string;               // the name of its only context when contextNames has one, else id.slice(3, 11); work branch lump/<lump>/<branchSuffix>,
                                      // execution worktree .lumpcode/worktrees/<work branch>/ (decision 4)
}

interface LumpExecutionResult {
  status: 'pushed' | 'nothingToDo' | 'failed' | 'cancelled' | 'cancelledAfterPush' | 'orphaned';
  finishedAt: string;
  executedSha?: string;               // the latest discovery branch sha the executor loaded (5b)
  ranContexts?: string[];
  droppedContexts?: { name: string; reason: string }[];  // failed validation (5b)
  branch?: string;                    // the work branch, lump/<lump>/<branchSuffix>
  pushedAt?: string;                  // branch counting (4) until the next ls-remote sees it
  message?: string;
}

type LumpExecutionFile = LumpExecution & {
  leftovers?: ExecutorLeftovers;      // written by the executor in running/ (6a); read by killExecutionLeftovers
  result?: LumpExecutionResult;       // set when the file moves to done/
};
```

## Planner (in memory; the reservation part under the context reservation lock)

```ts
// One lump on one discovery branch, as branch discovery read it (the Vocabulary's "line").
interface DiscoveredLine {
  lumpName: string;
  discoveryBranch: string;
  sha: string;                        // becomes LumpExecution.plannedSha
  trigger: LumpTrigger;
  baseBranch: string;
  contexts: Array<{ name: string; priority: number; dependsOnContexts: string[] }>;  // toDo, dependencies finished
  error?: string;                     // config or contexts failed: the line is skipped
  discoveryRuleIndex?: number;        // index of the first lump discovery rule matching the branch: ties go to the lower (decision 12)
  numberOfContextsPerBranch?: number;           // the lump config's, read with the line
  maximumNumberOfConcurrentBranches?: number;   // the lump config's, read with the line
}

// One lump's next LumpExecutions, in order (decisions 4, 12): each entry is one line and up to
// numberOfContextsPerBranch contexts, taken each time as the best free contexts across the lump's lines
// (the same line can come several times in a row), within maximumNumberOfConcurrentBranches.
interface PlanningQueueEntry {
  line: DiscoveredLine;
  contextNames: string[];
}
type PlanningQueue = PlanningQueueEntry[];

// The fill: each due item of the batch, in order, shifts its lump's PlanningQueue and becomes a LumpExecution
// (or ends nothingToDo when the queue is empty). The batch is the first n due items, n = maxParallelRun minus
// the worker's LumpExecutions queued or running.
```

## Branch discovery child

```ts
// A child process of the planner or of `lumpcode run`: takes a discovery worktree slot's lock itself
// (ensureDiscoveryWorktreeLatest), moves the slot to the branch's latest sha if behind (it resolves the target
// itself, ls-remote under the lock), then loads the lumps there.
interface BranchDiscoveryInput {
  branch: string;
  lumps: Array<{ lumpName: string; triggers: LumpTrigger[] }>;
  maxDiscoveryWorktrees?: number;     // the planner's pool size (start --maxParallelRun included); default local.json alone
}
type BranchDiscoveryResult = BranchMoveFailure | BranchDiscoveryLines;
interface BranchMoveFailure {
  ok: false;
  branch: string;
  stage: 'fetch' | 'reset' | 'envFiles' | 'refreshCommand' | 'timeout';
  error: string;
}
interface BranchDiscoveryLines {
  ok: true;
  branch: string;
  sha: string;
  moved: boolean;
  lines: DiscoveredLine[];
  skipped?: Array<{ lumpName: string; reason: 'disabled' | 'notDiscoveryBranch'; message: string }>;  // no line, cached per sha
}
// The same child also serves inspection commands in dedicated mode (decision 7): lump-plan, lump-status and
// context-status send a BranchInspectInput (branch, lumpName, what to read) and get a BranchInspectResult back;
// their fields are in packages/apps/cli/src/types/BranchDiscovery.ts (built by independent-run).
// The child writes LUMPCODE_BRANCH_DISCOVERY_READING on stdout once its slot is in place: the parent's 15-minute
// read timeout starts there (decision 1b); its answer is one LUMPCODE_BRANCH_DISCOVERY_RESULT line.
```

## Executor

```ts
// Cleanup data of a running executor: in its own `running/` file (LumpExecutionFile.leftovers), no other file.
interface ExecutorLeftovers {
  worktreePath: string;               // removed by killExecutionLeftovers only if its lock reason still names the LumpExecution
  calls: Array<{ pgid: number; startId: string } | { scope: string }>;  // agent and shell calls in progress
}
// The executor keeps the list in memory and is its file's only writer (the owner in the file name): each
// change (add an entry when a call starts, remove it when the call ends) goes through one in-process queue
// and FileQueue.update rewrites the whole running/ file (temp file, rename); never read back to be modified.
// A crash between spawning a call and recording it can leak that call's group (a small window).
// killExecutionLeftovers (6a), for a LumpExecution whose owner is dead, kills each listed call whose start id still
// matches (never a reused pid); then, under the git lock, it removes the worktree at worktreePath
// (`git worktree remove -f -f`: the second -f overrides the lock) only if its lock reason still names the
// LumpExecution. It changes no queue file (orphan recovery completes it afterwards). Never called with the git
// lock held; resumable: tolerates calls already dead and a worktree already removed.
```

The executor's step 3 runs with cwd = its execution worktree, `.lumpcode/worktrees/lump/<lump>/<branchSuffix>/`.

### Transcripts

`<main worktree>/.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<lumpExecutionId>.*` (today's folder, gitignored; the file is named by LumpExecution instead of by tick stamp). Written by the executor unless `writeTranscripts` is `false` (as today); not a git mutation, so no git lock. `transcript --execution <id>` opens it; `--list` sorts LumpExecutions by `createdAt`.

## Orchestrator status

```ts
// One in-memory state in the orchestrator; the tick and the planner update their part, and one
// function writes the whole file (temp file, rename) on every change: branch discovery child start and end, end of a tick,
// end of a batch.
interface OrchestratorStatus {         // status/orchestrator.json
  version: 1;
  updatedAt: string;
  watchedBranches: Array<{            // primaryBranches, expanded
    branch: string;
    remoteSha?: string;                // last ls-remote
  }>;
  discoveryWorktreeSlots: Array<{      // the discovery worktree pool (decision 5)
    index: number;                     // 0 = the main worktree
    branch?: string;
    refreshedSha?: string;             // lumpcode-refreshed
    lastReadAt?: string;
    held: boolean;                     // a branch discovery child holds its lock (the orchestrator's or a run's)
    lastMoveError?: { branch: string; at: string; error: string };
  }>;
  groups: Array<{
    id: string;
    discoveryBranch: string;
    cron: GroupCron;                   // normalized: default */5 * * * *, UTC
    nextFireAt?: string;
    lastFiredAt?: string;
    state: 'ok' | 'disabled' | 'invalidFile' | 'duplicateId';
    error?: string;
  }>;
}
```

## Git

```ts
// `git worktree lock --reason '<json>'` on an execution worktree: ownership only, never a reservation (decision 6)
interface WorktreeLockReason extends ProcessOwner {
  lumpExecutionId: string;
}
```

| What | Name | Written by |
| --- | --- | --- |
| Discovery worktree (one per discovery worktree slot) | slot 0 = the main worktree; slots 1 to `maxDiscoveryWorktrees` − 1 at `.lumpcode/discovery/<index>/`, with `lumpcode-refreshed` (`{ branch, sha }` of the last finished refresh) and `lumpcode-last-read` (time of the last read, for the least-recently-used choice) in its private git dir; a slot whose branch is gone is detached by the supervisor and reused; slots beyond the pool size are removed, slot 0 never ([5](requirements.md#d5)) | `ensureDiscoveryWorktreeLatest`, called by every branch discovery child ([5a](requirements.md#d5a)) |
| Execution worktree | `.lumpcode/worktrees/<work branch>/` (`git worktree add --detach --lock --reason <json>` in one call, final from step 1) | Executor ([5b](requirements.md#d5b)) |
| Mirror ref (private fetch) | `refs/lumpcode/mirror/<pid>-<startId>/<branch>` | `refreshRemoteTrackingRefs`: tick, `run`, executor, slot move ([5e](requirements.md#d5e), [5f](requirements.md#d5f)); deleted by its transaction |
| Work branch | `lump/<lump>/<branchSuffix>` (fixed by the planner; one context: its name, else 8 characters of the LumpExecution id) | Executor |

The supervisor deletes mirror refs and worktrees whose owner is dead ([5e](requirements.md#d5e), [6a](requirements.md#d6a)).
