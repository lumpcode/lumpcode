# Project config

`.lumpcode/project.json` is committed. It names the project, sets the primary branch, and holds team defaults every lump inherits.

`lumpcode project-setup` writes this file next to `.git`. Commit it.

```json .lumpcode/project.json
{
  "$schema": "https://lumpcode.com/schemas/projectConfig.schema.json",
  "projectName": "my-monorepo",
  "primaryBranch": "dev",
  "command": "claude-code",
  "maximumNumberOfConcurrentBranches": 2
}
```

## Fields

| Field | Required | Notes |
| --- | --- | --- |
| `projectName` | yes | Letters, digits, `_`, `-` only. Names the worker's folder, `~/.lumpcode/workers/<projectName>/`. |
| `primaryBranch` or `primaryBranches` | yes after merge with local | Integration line. Either this file or `local.json` may supply it; local wins. Deprecated alias: `projectBaseBranch`. |
| `command` | no | Fills in the lump's `agent.command` when the lump leaves it out. Tag only, not a `.ts` path. |
| `maximumNumberOfConcurrentBranches` | no | Lump default. |
| `keepHistory` | no | Lump default. |
| `writeTranscripts` | no | Lump default. Omit means on. |
| `envFiles` | no | Dedicated only. Globs of ignored files copied into every worktree a run uses. See [Prepare every worktree](#prepare-every-worktree). Local wins. |
| `refreshCommand` | no | Dedicated only. Shell command run in every worktree a run uses, before lumps load: installs, builds, codegen. See [Prepare every worktree](#prepare-every-worktree). Local wins. |
| `branchPrefix` | no | Namespace of every work branch. Default `lump/`. Project only: `local.json` rejects it. See [Work branch prefix](#work-branch-prefix). |

Unknown keys fail. Do not put `mode`, `disabled`, `maxParallelRun`, `maxDiscoveryWorktrees`, or `verbose` here. Those are [local](local.md).

`project-setup` infers `projectName` from `git remote get-url origin` or the directory basename if you omit `--projectName`. `--primaryBranch` defaults to `main`.

## Prepare every worktree

A worker reads lumps and runs them in fresh git worktrees ([The worker's worktrees](../start/run.md#the-workers-worktrees)), and it loads each lump config, its imports and its contexts there before any workflow code runs. Two fields give every worktree what that needs:

```json .lumpcode/project.json
{
  "projectName": "my-monorepo",
  "primaryBranch": "dev",
  "envFiles": [".env", ".env.*", "**/.env"],
  "refreshCommand": "npm install && npm run build"
}
```

- **`envFiles`** copies ignored files from the worker clone into each new worktree: `.env` files, `.npmrc`, a token file. Globs are relative to the clone. A folder ignored as a whole, such as `node_modules/`, is never searched: name a file inside one by its full path. Only files the branch ignores are copied; a tracked file is never overwritten.
- **`refreshCommand`** runs with `sh -c` in each worktree after the copy, each time it moves to a new commit, and again after a run switches to its work branch. Install dependencies there with `npm install`, not `npm ci`, which deletes `node_modules` on every move. Build what the config imports. `LUMPCODE_PROJECT_ROOT` holds the path of the worker clone. If it fails or runs past 15 minutes, the worker skips that branch, or ends that run, and tries again later; `worker-status` shows the last error.

What goes where:

| The preparation | Where |
| --- | --- |
| What the config load needs: `.env` files, dependencies, a build the config or `contexts` imports | `envFiles` and `refreshCommand` here |
| What only the work needs: seed a database, start a dev server, tear it down after the batch | `prepare()` and `finish()` in `config.ts` ([Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch)) |

`contexts` is never a place for setup: it runs in shared discovery worktrees, before the switch to the work branch. A laptop `run` uses neither field: it works in your checkout as it is.

## Work branch prefix

Every work branch is `<branchPrefix><lumpName>/<suffix>`, `lump/…` by default. Set `branchPrefix` to give Lumpcode's branches a namespace of your own:

```json .lumpcode/project.json
{
  "projectName": "my-monorepo",
  "primaryBranch": "dev",
  "branchPrefix": "auto/"
}
```

- **Format**: one or more git branch-name segments, each ending with `/`: `auto/`, `bots/auto/`. A segment uses letters, digits, `.`, `_` and `-`. It cannot start with `.` or `-`, contain `..`, or end with `.` or `.lock`.
- **Disjoint from your primary branches**: the prefix may not overlap `primaryBranch`, `projectBaseBranch` or any `primaryBranches` entry, exact or glob, in this file or in `local.json`. `auto/` with `auto/*` fails, and so do `main/` with `main` and `feature/bot/` with `feature/*`, since git cannot hold both. `release/bot/` with `release/v1/*` is fine.
- **One prefix at a time**: open-branch counting, `clean` and the worker's cleanup only see branches under the current prefix. Merge or [`clean`](../reference/commands.md#lumpcode-clean) the open work branches before you change it.

On a worker, the prefix is read from `project.json` on your remote's primary branch, like every other field here.

## Merge

Shared keys present on both project and local: **local wins**. After merge, a primary source is required.

Lump defaults (`command` for `agent.command`, `maximumNumberOfConcurrentBranches`, `keepHistory`, `writeTranscripts`): **lump > local > project**, only when the lump leaves the field undefined.

On a worker, `project.json` is read from your git remote's primary branch, not from the clone, and `local.json` from the clone. The worker reads them **once**, when it starts: run `lumpcode restart` after you push a `project.json` change or edit `local.json`.

## What to commit

A project root is a directory that contains both `.git/` and `.lumpcode/`. Commit `project.json`, `.lumpcode/.gitignore`, `.lumpcode/tsconfig.json`, [groups](groups.md), and lump folders with the product code. Gitignore `local.json`.

`.lumpcode/.gitignore` ignores `local.json`, `.cache/`, `.types/`, `worktrees/`, `discovery/`, `contextStatusRecord.json`, `history/`, and `transcripts/` under `.lumpcode/`. `.types/` holds generated [editor types](../reference/packages.md#editor-types). `setup` and `project-setup` write that file once. When a branch's committed ignore files lack one of these paths, `run`, `lump-plan`, and the worker add it to the repository's `.git/info/exclude` and never edit a tracked file, so switching branches stays clean.

An existing project adds the file itself: `run` and `start` never write it. Commands that write under `.lumpcode/` (`run`, the worker, `lump-plan`, `lump-create`) only make sure git ignores what they write: when no ignore file covers `.lumpcode/.cache/`, `.lumpcode/.types/` or `.lumpcode/**/transcripts/` yet, they append that line to the root `.gitignore` (in a worker's worktrees, to the repository's `info/exclude`). Commit that change, or add the `.lumpcode/.gitignore` above.
