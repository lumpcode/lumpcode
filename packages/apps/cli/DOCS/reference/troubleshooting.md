# Troubleshooting

Status that looks wrong, busy workspaces, a worker that skips a lump, and other surprises.

## Status looks `toDo` after I merged

The marker string `LUMP: <lumpName> - <contextName>` is missing from git history on `origin/<baseBranch>`. Lumpcode looks for it anywhere in a commit message, so a rebase merge keeps it, but a squash merge replaces the messages: keep that line in the squash message.

Fix: put the string back, or:

```bash
lumpcode context-status myLump myContext --setToFinished
```

That pushes an empty marker commit on the base branch. Use sparingly.

`branchPushed` is not `finished`. Dependencies wait on merge, not on a PR existing.

## `lump-status` versus `worker-status`

| Command | Question |
| --- | --- |
| `worker-status` | Is the worker running? Which groups fire when, what is queued and running? |
| `lump-status` | What is each context’s git state? |

They do not answer each other. [Commands](commands.md#three-commands-named-status).

## `workspacePathBusy` / `gitCommonDirBusy`

`workspacePathBusy`: on a laptop, another `run` holds this checkout, and `run` fails fast. `gitCommonDirBusy`: another Lumpcode process held the repo's shared git database lock for 15 minutes while this one waited, logging every 30 seconds, so it gave up. On a worker clone, a run whose execution worktree is held by another live process ends `failed` (`worktree busy`) and its contexts are planned again later.

If you just `stop --force`d, the next process removes a stale lock when the PID is dead. You should not delete lock files by hand.

## Dedicated mode wiped my files

`mode: "dedicated"` gives **this clone** to Lumpcode: the worker moves its checkout between branches and discards any change in it. That is why the [worker](../start/worker.md) is a second folder you never edit. Laptops stay on `shared`.

There is no undo inside Lumpcode. Recover from git if the work was committed; if it was only in the working tree, it is gone.

## `local.json` missing

```text
Missing .lumpcode/local.json. Run `lumpcode setup` or `lumpcode project-setup` to scaffold it, …
```

Every command that reads the project needs it, not only `run` and `start`: `lump-plan`, `lump-status`, `context-status`, `clean`, and the worker commands fail the same way. It is gitignored, so every new clone of a repo that already commits `.lumpcode/` lacks it, a worker clone included. Run `lumpcode setup` there: it keeps the committed files and asks for this machine's [mode](../config/local.md#modes). `lumpcode project-setup` is for a repo with no `.lumpcode/` yet; it refuses with `A Lumpcode project already exists` otherwise.

## Worker ignored my config change

The worker reads `local.json`, and `project.json` from your git remote's primary branch, once, when it starts. Run `lumpcode restart` after an edit or a push. Lumps and [groups](../config/groups.md) need no restart.

## Worker does not pick up my new lump

1. The lump must be on a branch the worker watches (usually the primary). Push and merge, then wait for the next fire of its group (every five minutes for `global`).
2. No group covers it: check `include` / `exclude` in your [groups](../config/groups.md). With no group file at all, the implicit `default` group covers every lump, but any group file, or a 0.11 file left in `.lumpcode/daemons/`, turns it off. `lumpcode worker-status` lists the groups it read. See [A group never fires](#a-group-never-fires).
3. Lump `"disabled": true` soft-skips (exit 0). Local `"disabled": true` pauses every lump on that machine (after `lumpcode restart`).
4. The lump's `maxParallelRuns` is reached: its earlier runs are still queued or running.
5. `maximumNumberOfConcurrentBranches` can skip while older `<branchPrefix><name>/*` branches (`lump/<name>/*` by default, see [`branchPrefix`](../config/project.md#work-branch-prefix)) are still open. A branch stops counting when its `LUMP:` lines are already on a branch outside that prefix, or when its tip is. Keep the line if you squash. Otherwise delete the branch or run `lumpcode clean --lumpName <name>`. See [Day to day](../start/worker.md#day-to-day-on-your-laptop).
6. Dedicated discovery allowlist: the lump’s `discoveryBranch` must match configured `primaryBranches`. Check `lumpcode worker-log`.
7. The lump fails to load in the worker's worktrees: a missing `.env` file or dependency needs [`envFiles` or `refreshCommand`](../config/project.md#prepare-every-worktree); a missing package, see [Cannot import a package](#cannot-import-a-package). A failed `refreshCommand` shows in `worker-status` under the discovery worktrees.

## Cannot import a package

Lumps import Lumpcode's helpers and recipes from `lumpcode`. [Packages](packages.md) explains where each import comes from.

| Message | What to do |
| --- | --- |
| `Cannot import lumpcode: install lumpcode (npm i -g lumpcode), or add it to the project.` | Run `npm i -g lumpcode` on this machine. An older install of `@lumpcode/cli` alone has no library: run `npm uninstall -g @lumpcode/cli` first. |
| `Cannot import @lumpcode/recipes: import from lumpcode instead, or add @lumpcode/recipes to the project.` (same for `cli-utils`, `cli-types`, `core`) | Change the import to `from 'lumpcode'`. Or add that package to the project's `package.json` and run `npm install` on every clone that runs the lump. |
| `… Install <package> in the project; only lumpcode comes with the lumpcode install.` | The lump imports another npm package. Add it to the project's `package.json` and run `npm install` on every clone that runs the lump, worker included. |

## Version warning from `lump-plan` or `run`

```text
@lumpcode/cli-utils 0.11.0 from the project differs from CLI 0.12.0. Update it, or remove it to use the copy installed with lumpcode.
```

The project installs its own copy of a Lumpcode package, and it is not the CLI's version. The lump still runs with the project copy; it is only a warning, and a worker writes it to its log. Update the project copy to the CLI's version. Or remove it from the project, import from `lumpcode` instead of `@lumpcode/*`, and the lump uses the copy installed with `lumpcode`. A project that pins `lumpcode` itself sees this after a global upgrade: upgrade both together.

## `lump-plan` printed no contexts

The path templates or matcher did not hit any files in this repo. `fromPathTemplate` only creates a context when every path of its template resolves to a real file. Change the paths to files that exist here, or start from the [smoke test](../examples/building-blocks.md#smoke-test).

Captures that include dots or spaces become illegal context names. Slug them in your `contexts` function or `matchFiles` callback.

## `lump-plan` succeeded, `run` did not

`lump-plan` reads the lump and lists its contexts. It does not create an execution worktree, take the run's lock, or run the agent. `run` does. Typical deltas: git fetch failure, `workspacePathBusy`, a failed `refreshCommand`, agent binary missing from `PATH` on that machine, dedicated allowlist.

`lump-plan` never calls the workflow, so a bug inside it shows up only on `run`. Watch the transcript, or set `keepHistory: true` to keep each call's prompt and output.

## Agent not found

The preset needs `grok`, `copilot`, `claude`, `opencode`, `codex`, `agy`, or `dsh` on `PATH` **on the machine that runs the lump**. A laptop install does not help the worker VM. Log in / auth that CLI on the worker too.

## A process the agent started keeps running

When an agent prompt or a `shell` call ends, fails, times out, or is stopped, Lumpcode kills the processes it left behind, such as an `npm run dev &` the agent started. On Linux with a working `systemd --user` session, each call runs in its own scope and nothing it starts can escape. Without one, Lumpcode falls back silently:

- **macOS, or Linux without a user session bus:** each call runs in its own process group instead. Background processes are still killed, but a process that deliberately leaves its group (`setsid`, a tool that detaches itself) keeps running. On a Linux worker VM, enable lingering for the worker user (`loginctl enable-linger <user>`) and run `lumpcode start` from that user's session to get full cleanup.

Native Windows is not supported from 0.12.0. Use WSL 2, which runs as Linux: keep the WSL VM running, keep the repo on the Linux filesystem, and install your agent inside WSL.

## Context name rejected

Names must match `^[a-zA-Z0-9_-]+$` and be unique. No `/` in a context `name`. Use `/` only in `dependsOnContexts` as `otherLump/contextName`. Captures from path templates that include dots or spaces will fail; slug them in your `contexts` function or `matchFiles` callback.

## Too many open branches

The cap is **per lump name**, across every discovery branch. A dedicated worker picks the highest-`priority` batch first, so a hotter `feature/*` branch is not stuck behind the primary. A run can still be skipped when the cap is already full of open `<branchPrefix><name>/*` branches (`lump/<name>/*` by default). Keeping the `LUMP:` line is what frees a squashed branch. Merge, raise the cap, or split lumps. See [Day to day](../start/worker.md#day-to-day-on-your-laptop).

## A group never fires

Groups only run on a **dedicated worker**; shared mode ignores them. `lumpcode worker-status` lists every group it read, with its state. File shape: [Groups](../config/groups.md#file-shape).

1. **Not listed.** The file is not on a branch the worker watches, or not pushed. Groups are read from your git remote, never from the clone's files. If `worker-status` says the worker schedules nothing, a 0.11 `.lumpcode/daemons/` folder may be turning off the implicit `default` group: [convert it](migrate-0-12.md#convert-daemon-files).
2. **`invalidFile`.** The file does not parse or has an unknown key (`cronSetup` or `maxParallelRun` left from 0.11, for example: see [Migrate to 0.12](migrate-0-12.md#convert-daemon-files)). The error names the field.
3. **`duplicateId`.** The same file name on two branches, or `<id>.json` beside `<id>.yml`. No copy runs: rename one.
4. **Ignored copy.** `discoveryBranch` must equal the branch the file is committed on, exactly. A copy on another branch, for example a feature branch cut from `dev`, does nothing.
5. **`disabled`.** The group has `"disabled": true`.
6. **Fired, ran nothing.** Its lumps had nothing to do, were disabled, or hit `maxParallelRuns` or `maximumNumberOfConcurrentBranches`. A new or re-enabled group also waits for its next occurrence. `lumpcode worker-log` says which.

Follow one run with `lumpcode worker-log --execution <id>`, the id from `worker-status` or `transcript --list`.

## A branch was not pushed

The workflow returned `push: false`, threw, or ran past the lump's `timeoutMillis` (2 hours by default). The context stays `toDo` and runs again on a later run. With several contexts per branch, `push: false` holds back that context only, while a throw holds back the whole batch. The last line of that context in the transcript (`══ <context> · workflow: …, not pushed · "<message>" ══`) says why. See [How a run works](../start/run.md#when-a-context-is-not-pushed).

## Worker cannot fetch or push

`worker-status` and the dashboard show a note such as `git read check failed: …` or `git write check failed: …`, with the error and when the check last passed. The worker clone lost read or push access to `origin`: an expired token, a revoked or read-only deploy key, or a network problem. Fix the credentials for the user that runs the worker; the checks recover on their own (write is retried every 5 minutes, sooner after a failed run or fetch). The checks only report, so groups keep firing and runs keep failing at `git push` until access is back. See [Git health](../start/observe.md#git-health).

## A branch was pushed, but the checks were red

That is `succeeded: false`: the work is pushed so you can finish it, marked as failing (`openPr` opens it as a draft). Return `push: false` instead when a red branch is not worth reviewing.

## "removed in 0.12.0"

`Lump fields removed in 0.12.0: …` fails the lump (`run`, `lump-plan`; the worker skips it). The line names each removed field the config still sets (`steps`, `prompt`, the old context sources, a top-level `command`, the lifecycle hooks, …) and its replacement. Convert each one: [The lean lump config](migrate-0-12.md#the-lean-lump-config).

`Function fields take a function since 0.12.0, not a module path: …` fails a lump that gives a field such as `workflow` or `disabled` a path string. Import the module in `config.ts` and pass the function.

`workflow is required.` fails a lump with no `workflow`. `JSON lump configs were removed in 0.12.0` fails a folder that has only a `config.json`. Rewrite either as a `config.ts` with a `workflow`. See [Migrate to 0.12](migrate-0-12.md).

## First PR looks like the prompt is wrong

That is the point of one context per branch. Tweak the workflow, push the lump, merge or close the bad PR. The next context uses the new version. Blast radius stays one review.
