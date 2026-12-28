# Leave a worker running

A worker is a second clone of your repo that runs every lump on a schedule and pushes one branch per run. You keep writing lumps and merging on your laptop. This is how Lumpcode is meant to run.

## A day with a worker

1. **Start it once.** On a clone you never edit, `lumpcode start` runs in the background. The committed `global` group checks every lump for work every five minutes.
2. **Push a new lump.** Nothing to deploy, register, or restart. The worker fetches your primary branch and finds the lump on its next pass.
3. **Branches arrive.** One `lump/<lumpName>/…` branch per run. Open the PR yourself or have it [opened automatically](../author/recipes.md#open-a-pull-request-after-push), adjust it if needed, and merge. The next pass skips what you merged.

## 1. Commit `.lumpcode/` first

Do the [First PR](first-pr.md) rehearsal on your laptop, then make sure `.lumpcode/` is committed and pushed, including `.lumpcode/groups/global.json` (if no group file is committed on any watched branch, the worker falls back to an implicit `default` group that runs every lump every five minutes). The worker reads lumps and [groups](../config/groups.md) from git, not from your laptop.

Every run gets fresh worktrees, and the worker loads your lump configs in them before any workflow code runs. If your lumps need ignored files (`.env`) or installed dependencies, say so in `.lumpcode/project.json`:

```json .lumpcode/project.json
{
  "projectName": "my-app",
  "primaryBranch": "main",
  "envFiles": [".env", ".env.*", "**/.env"],
  "refreshCommand": "npm install"
}
```

`envFiles` are copied from the worker clone into each worktree; `refreshCommand` runs in each one. Use `npm install`, not `npm ci`. See [Project config](../config/project.md#prepare-every-worktree).

## 2. Make a second clone

Clone the same repo into a folder you never edit. Another directory on your laptop is enough (`~/lumpcode-worker`). An always-on machine, such as a small server or VM, is the setup Lumpcode is built for, but you do not need one to start. Linux and macOS work; on Windows, use WSL 2 as Linux: keep the WSL VM running, keep the repo on the Linux filesystem, and install your agent inside WSL.

That clone needs:

- git 2.33 or newer, able to fetch and push to `origin`, with `user.name` and `user.email` set
- Node.js 22+ and `npm i -g lumpcode`
- your CLI agent on `PATH`, already logged in
- the ignored files your `envFiles` name, such as `.env`, copied in once

## 3. Start it

```bash
cd ~/lumpcode-worker
lumpcode setup
```

`.lumpcode/` is already in git, so setup only writes this machine's `.lumpcode/local.json`. Pick **dedicated** mode. Setup then offers to leave a worker running; otherwise run `lumpcode start`.

```json .lumpcode/local.json
{
  "mode": "dedicated"
}
```

> [!WARNING]
> `mode: "dedicated"` gives this clone to Lumpcode. The worker moves its checkout between branches and discards any change in it. Never pick it for a checkout you also edit.

By default the worker has one run at a time. Each run gets its own worktree under `.lumpcode/worktrees/`. Once the machine can handle two agent sessions, add `"maxParallelRun": 2` to this file and run `lumpcode restart`. If disk is tight, also set `"maxDiscoveryWorktrees": 1`: it defaults to `maxParallelRun`. See [Capacity](../config/local.md#capacity) and [The worker's worktrees](run.md#the-workers-worktrees).

## 4. Check on it

```bash
lumpcode worker-status    # is it running, its groups, what is queued and running
lumpcode dashboard        # the same, live in a browser
lumpcode transcript --lumpName myFirstLump   # follow what the agent is doing
```

More in [Watch it work](observe.md).

## Agent sessions

Every agent session a run opens stays on the machine that ran it, in the agent's own storage (`~/.claude`, `~/.codex`, …). The worker cleans them up on its own:

- a session that lives for one workflow (the default) is deleted when the workflow ends, or shortly after if its run was killed;
- a session a lump keeps across runs of a context is deleted when the context is finished or after it sat unused for its `maxIdleDays` (30 by default).

A session started on one worker is never picked up by another machine. To see what this machine holds, run `lumpcode session-list`; to free one by hand, `lumpcode session-delete --lump <lumpName>` ([Commands](../reference/commands.md#sessions)). How lumps name and keep sessions: [Sessions](../author/workflows.md#sessions).

## Followups

A lump with a [`followup`](../author/followups.md) leaves one process per run on the worker after the push: it keeps the run's worktree and sessions, and answers what arrives on the branch until the branch is merged or deleted. The worker starts a crashed one again and closes it when its branch merges. `lumpcode stop` and `restart` leave followups running; while the worker is stopped, nothing restarts them or notices a merge.

```bash
lumpcode followup-list               # the followups on this machine, with their host state
lumpcode followup-close <id>         # end one now: its onClose handlers run, then its worktree and sessions go
```

## Day to day, on your laptop

- Add or change a lump, check it with `lumpcode lump-plan <lumpName>`, push, merge. The worker picks it up.
- Merge what is good. If you squash, keep the `LUMP: <lumpName> - <context>` line in the message, it is how Lumpcode knows the item is done.
- Pause a lump with `"disabled": true`, push, merge. The worker skips it and stays up.
- Change when lumps run, or give one a bigger share, with a [group](../config/groups.md). Push it; no restart.
- Cap a lump's branches on the remote with `maximumNumberOfConcurrentBranches` so the worker waits for your reviews. A branch stops counting once the worker has fetched a non-lump branch that contains its tip, or that already has every `LUMP: <lumpName> - <context>` line from that branch. Keep those lines when you squash or rebase. A branch with no line, or a squash that drops one, still counts until you delete it (`lumpcode clean --lumpName <name>`, or the host's delete-branch-on-merge).
- Run a lump one execution at a time with `maxParallelRuns: 1`, while other lumps still use the worker's `maxParallelRun`. A pushed branch does not count toward it, so pair it with `maximumNumberOfConcurrentBranches` to let a few branches wait for review. See [lump config](../config/lump.md).

Changed `.lumpcode/local.json` on the worker, pushed a `project.json` change, or upgraded the CLI? Run `lumpcode restart`. Lumps and groups are re-read from git; the worker reads its own config once, when it starts. A `--maxParallelRun` you passed to `start` or `restart` wins over `local.json` until you `stop` then `start` without it ([Capacity](../config/local.md#capacity)).

`lumpcode stop` lets running lumps finish and push, then stops the worker. `lumpcode stop --force` stops them too. Neither stops a followup: use `lumpcode followup-close <id>`.
