# Write a followup

A context's work does not end at `git push`. Review comments, a red CI, a request in a chat: they arrive later, on the pushed branch. `followup` is the lump's third function, after `contexts` and `workflow`. On a worker it starts once a run has pushed, keeps the run's worktree, opens the listeners you write, and lives until the branch is merged or deleted, or until you close it. It talks to the same agent sessions that wrote the code.

Lumpcode does not poll GitHub or any other host. Your listeners do, or the kit helpers `openPr` and `listenPrComments`.

## A first followup

```ts .lumpcode/lumps/tickets/config.ts
import { defineConfig, fromPathTemplate, listenPrComments, openPr } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ TICKET: 'tickets/{NAME}.md' }),
  async workflow({ context, agent }) {
    const impl = await agent.session({ name: 'impl', lifespan: 'context' })
    await impl.prompt(`Implement @${context.variables.TICKET}.`)
  },
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch === undefined) return
    return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
  async followup({ branch, contexts, finishResult, workspacePath, lock, git, state, close, onClose, log }) {
    if (branch === undefined || !finishResult?.succeeded) return close() // nothing pushed or no PR
    listenPrComments({ provider: 'github', prId: finishResult.id, branch, workspacePath, state, onClose, log }, async (comment) => {
      await lock(async () => {
        const target = await contexts.ofCommit(comment.commitSha)
        if (target === undefined) return
        const impl = await target.agent.session({ name: 'impl' })
        await impl.prompt(`Address this review comment on ${comment.path ?? 'the PR'}: ${comment.body}`)
        const { committed } = await git.commit({ message: `Address review ${comment.id}`, context: target })
        if (committed) await git.push()
      })
    })
    onClose(({ reason }) => log(`${branch.name} ended: ${reason}`))
  },
})
```

The run pushes `lump/tickets/<ticket>` and `finish` opens the PR. Its followup receives the PR in `finishResult` and polls its review comments every minute. Each comment goes to the context whose commit it is on, in the `impl` session the workflow created, and the fix is pushed to the same branch. When the PR is merged, the followup ends: `onClose` runs, then the sessions, the worktree and the local branch are removed.

## When a followup starts

A followup starts at the end of a dedicated run (on a worker, or `lumpcode run` on a worker clone) when the lump has a `followup`, at least one context ran, and every context that ran returned normally, pushed or `push: false`. There is one followup per run, whatever the number of contexts.

None starts when:

- a workflow threw, timed out or was cancelled, or the push failed;
- no context ran (nothing to do, or the run failed before its first workflow);
- the run is in shared mode (a laptop `run` logs a warning and goes on without one);
- the machine is Windows (warned; the worktree is removed as usual).

A `lumpcode run` that starts a followup while no worker runs warns that nothing relaunches it after a crash nor closes it when its branch merges until `lumpcode start`; close it by hand with `lumpcode followup-close <id>`.

## What the function receives

| Field | What it is |
| --- | --- |
| `branch` | The pushed branch: `name`, `baseBranch`, and `isClosed()`. `undefined` when the run pushed nothing. |
| `contexts` | Every context that ran, each with `context`, `result` (the workflow's return), `pushed` and an `agent` bound to it. `contexts.ofCommit(sha)` finds the context a commit belongs to. |
| `finishResult` | The JSON value returned by `finish` (`undefined` when `finish` is omitted, returned nothing, or failed). |
| `workspacePath` | The run's execution worktree, handed over to the followup at the same path. |
| `projectRoot` | The project workspace (the clone's main worktree). |
| `lumpVariables` | The lump's `lumpVariables`. |
| `shell` | Runs a command in `workspacePath`, as in a [workflow](workflows.md#run-commands). |
| `log` | Writes a line to the run's transcript. |
| `lock` | Runs a function alone on the workspace: [Lock](#lock). |
| `git` | Fetches, commits and pushes under the git lock: [Git](#git). |
| `once` | Runs a function once per followup and keeps its JSON value across restarts: [once and state](#once-and-state). |
| `state` | A JSON key-value store kept across restarts: [once and state](#once-and-state). |
| `close` | Ends the followup: [Close a followup](#close-a-followup). |
| `onClose` | Registers a handler that runs when the followup ends. |

There is no `signal` and no time limit: a followup lives until it is closed.

## Register listeners, then return

`followup` sets things up and returns. Start timers, polling loops or webhook servers, call `onClose`, and let the function resolve. It must return within 5 minutes: past that, the host logs an error, exits, and is relaunched as a failure. Never `await` a loop that runs until the end, and never wait for `onClose` inside it.

`followup` can be called several times for one run: each time its host starts again (after a crash, a reboot or an upgrade) it runs from the top. Write it so a second call is safe: use `once` for what must happen one time (opening the PR), and `state` for what your listeners have already handled. In-process listeners stop with the host and start again with it. An external registration (a webhook on your git host) must cope with that, for example by checking for an existing one first.

An error thrown from a timer or callback, or a rejected promise nobody awaits, makes the host exit as a failure; it is relaunched, but your listeners restart from scratch. Catch errors in your own timers and callbacks and `log` them. `listenPrComments` already catches its handler's errors.

## Files and paths

Read the files a followup needs from `workspacePath` (the branch workspace) or `projectRoot` (files that exist on this machine only, such as a gitignored token), never next to `import.meta.url`. The config is loaded from a discovery worktree that the host gives back before calling `followup`, so files beside the config may have changed or moved by the time a listener reads them. Agent command modules named by tag resolve from `workspacePath/.lumpcode/commands/` for the same reason.

## Sessions

Each context's `agent` opens sessions as in a [workflow](workflows.md#sessions). `agent.session({ name })` gets the session the workflow created with `lifespan: 'context'` for that context, with `resumed: true`, or creates one. It works because the followup keeps the run's worktree, at the path the session was created in.

- A `'context'` session lives until the followup closes, and the context's other limits apply as usual (`maxIdleDays`). A session is never removed for its finished context while its followup still holds it.
- An ephemeral session (anonymous, or named without `lifespan`) lives as long as the followup's host process: it ends when the followup closes, or is cleaned up after a crash. Call `session.delete()` to free a one-shot session sooner.
- A workflow's ephemeral names are its own: the followup's `agent.prompt()` uses its own `'default'` session, not the workflow's.

## Lock

`lock(fn)` runs `fn` alone: a second `lock` waits for the first. Calls inside it do not wait on it (it is reentrant). Use it around anything that changes the workspace, so two events do not edit, commit and push at the same time. Outside `lock`, `shell`, `agent` and `git` calls run as soon as you make them, and concurrent ones are your risk.

Once the followup is closed, a new `lock` throws.

## Git

`git` is the same object as in a workflow ([Commit and push to another branch](workflows.md#commit-and-push-to-another-branch)), with two differences in a followup:

- `git.push()` without `to` pushes to the run's branch. When the run pushed nothing there is no such branch, and `to` is required.
- `git.commit({ message, context })` names the context in a trailer and keeps your subject:

  ```text commit
  fix: address review 123

  LUMP-Followup: tickets - add-auth
  ```

  That trailer is not a marker: status, the open-branch count and `clean` ignore it, and `contexts.ofCommit(sha)` reads it, so a later comment on that commit reaches the same context. Without `context`, the message is kept as is.

`contexts.ofCommit(sha)` returns the context whose `LUMP:` marker the commit carries, else the one its `LUMP-Followup:` trailer (or an older `LUMP followup:` line) names, else `undefined` (a commit by a person, or a sha a rebase removed). It fetches the branch first when it does not know the sha.

Once the followup is closed, `git.commit` throws, and so does `git.push` to the run's branch. A push to the run's branch checks the remote right before pushing, so a branch merged or deleted during an agent turn is never pushed again.

## once and state

```ts
const threadId = await once(() => createChatThread(branch.name), 'chat-thread')
const seen = (await state.get<string[]>('seen')) ?? []
await state.set('seen', [...seen, commentId])
```

`once(fn, key?)` runs `fn` on its first successful call with that key and stores its value in the followup's record. Every later call, in this process or after a restart, returns the stored value without running `fn`. The value must be JSON. A throw stores nothing, so the next call runs `fn` again. `key` defaults to `'default'`.

`state.get(key)`, `state.set(key, value)` and `state.delete(key)` read and write JSON values in the same record. Writes are atomic and kept across restarts. Both are cleared when the followup closes. State shared between followups or lumps is yours to keep, at a path under `projectRoot`.

## Close a followup

A followup with a pushed branch ends on its own when the worker sees, within about 30 seconds:

| Seen | `reason` |
| --- | --- |
| Every pushed context is `finished` (its `LUMP:` line is merged) | `'merged'` |
| The branch is gone from the remote without that | `'branchDeleted'` |

Contexts that returned `push: false` play no part. A followup with nothing pushed has nothing to watch: it lives until it is closed. Any followup can be closed early:

- `close()` inside the followup. It resolves at once; `return close()` is the usual way to say a run needs no followup.
- [`lumpcode followup-close <id>`](../reference/commands.md#followups) from the clone, with `reason: 'closed'`.

`branch.isClosed()` turns `true` as soon as a close is requested or detected. It checks the remote at most every 10 seconds, so a listener can call it before each event.

When a followup ends, Lumpcode waits for `followup` to return and for any running `lock`, `agent` or `shell` call to finish, then:

1. runs the `onClose` handlers in the order they were registered, with `{ reason }`;
2. ends the followup's ephemeral sessions, and deletes the `'context'` sessions of its contexts held in its worktree;
3. removes the worktree and the local branch;
4. removes the followup's record, then the host exits.

A host that dies during these steps is relaunched and goes on, so a handler runs **at least once**: make it safe to run twice. `followup-close --force` skips the handlers.

## Open a PR and answer review comments

`openPr` and `listenPrComments` are kit helpers for GitHub (they need `gh` on `PATH`, logged in).

| Helper | What it does |
| --- | --- |
| `openPr({ provider, branch, contexts, workspacePath, retries?, retryDelayMs?, signal? })` | Call from `finish` to open a PR from `branch` into its base (or return the open one), and return its result to `followup` as `finishResult`. Retries transient provider failures (4 retries by default, exponential backoff) and never throws: returns `{ succeeded: true, id, url, created }` or `{ succeeded: false, error }`. The title is the `LUMP:` line of the pushed contexts, the body their messages and the contexts not pushed. A draft when a pushed context returned `succeeded: false` (`draftOnFailure: false` turns that off). `title` and `body` take functions of `{ branch, contexts }`. |
| `listenPrComments({ provider, prId, branch, workspacePath, state, onClose? }, handler)` | Polls the PR's review comments (every minute; `pollIntervalMs` changes it) and calls `handler` once per new comment, oldest first. A comment is marked handled in `state` when `handler` resolves, so a restart skips it and a throwing handler sees it again. Stops when `branch.isClosed()`, on `onClose`, or on the returned `stop()`. Pass `log` to see poll and handler errors. |

Each comment gives `id`, `body`, `commitSha` (for `contexts.ofCommit`), `path`, `line`, `author`, `createdAt` and `url`.

## Lumps that push nothing

A followup also starts when every context returned `push: false`. `branch` is `undefined`, every context has `pushed: false`, and the followup lives until it closes itself or you run `followup-close`. Its worktree is still the run's, at `.lumpcode/worktrees/lump/<lumpName>/<context>/` with one context per run, so the same path every time.

A context that returns `push: false` stays `toDo`. On a scheduled lump the next group fire would plan it again and start a second followup. Filter it out in `contexts` while a followup holds it: `listFollowups` reads `lumpcode followup-list --json` and returns one entry per followup (`id`, `lumpName`, `contexts`, `pushed`, `hostLive`, `closing`, …).

```ts
contexts: async ({ projectRoot }) => {
  const held = new Set(
    (await listFollowups({ projectRoot, lumpName: 'watcher' })).flatMap((f) => f.contexts.map((c) => c.name)),
  )
  return ['nightly-report'].filter((name) => !held.has(name)).map((name) => ({ name, variables: {} }))
},
```

The record exists before the run's contexts are released, so two fires never both start one. When the followup closes, the context comes back and the next fire sets it up again.

### Example: a coordinator per feature branch

Lump branches go into feature branches, each reviewed by PR. A coordinator watches the PRs of one feature branch with its own prompts and rules: rebase, fix conflicts, merge what is ready into the feature branch. It pushes nothing of its own, so it lives in its followup.

```ts .lumpcode/lumps/coordinator/config.ts
import { defineConfig, listFollowups } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  discoveryBranches: ['feature/*'],
  contexts: async ({ projectRoot, discoveryBranch }) => {
    const feature = discoveryBranch.replace(/^feature\//, '')
    const running = await listFollowups({ projectRoot, lumpName: 'coordinator', contextName: feature })
    return running.length > 0 ? [] : [{ name: feature, variables: {} }]
  },
  async workflow({ context, agent }) {
    const coordinator = await agent.session({ name: 'coordinator', lifespan: 'context', maxIdleDays: 365 })
    await coordinator.prompt(`You coordinate the lump branches that target feature/${context.name}. Read AGENTS.md.`)
    return { push: false }
  },
  async followup({ contexts, git, shell, lock, log, close, onClose }) {
    const entry = contexts[0]
    if (entry === undefined) return close()
    const feature = `feature/${entry.context.name}`
    const coordinator = await entry.agent.session({ name: 'coordinator' })

    const look = () => lock(async () => {
      if (!(await shell(`git ls-remote --exit-code --heads origin ${feature}`)).succeeded) return close()
      await git.fetch()
      if ((await shell(`git merge-base --is-ancestor origin/${feature} origin/dev`)).succeeded) return close()
      await shell(`git reset --hard origin/${feature}`)
      await coordinator.prompt(`Merge the lump branches into ${feature} that are ready, in your order; fix conflicts.`)
      if ((await git.commit({ message: `Coordinate ${feature}` })).committed) await git.push({ to: feature })
    }).catch((error: unknown) => log(`coordinator: ${String(error)}`))

    const timer = setInterval(() => void look(), 5 * 60_000)
    onClose(({ reason }) => {
      clearInterval(timer)
      log(`coordinator of ${feature} closed: ${reason}`)
    })
  },
})
```

- `contexts` returns the feature branch only while no followup holds it. The workflow sets up a `'context'` session and returns `push: false`, so nothing is pushed and the followup starts with the worktree and the session.
- Every 5 minutes the followup checks whether the feature branch was merged into `dev` or deleted, and closes itself then; otherwise its agent works in the worktree, and `git.push({ to })` sends the result to the feature branch.
- Closing (by itself, or `lumpcode followup-close <id>`) frees the session and the worktree; on the next fire `contexts` returns the feature branch again and the setup runs again.
- A coordinator above all features works the same way on `dev`, with one fixed context name.

Limits: followups live on the worker that ran the setup, so two workers on one project would each start a coordinator. When a coordinator changes another lump's branch, its commits are not markers, and that lump's status does not change.

## On the worker

### The host

Each followup runs in its own detached process, the **host**, on the machine that ran the run. Its id is the run's id (`le-…`), the one `transcript` and `worker-status` show. `lumpcode followup-list` lists the project's followups with their host state; [Commands](../reference/commands.md#followups) has both followup commands.

The host loads the lump config from the latest commit of the run's discovery branch, through a discovery worktree, on every start. So a host started again after a crash or a `restart` runs the newest `followup`, while a host that keeps running keeps the code it loaded: merging a config change does not stop it. When the discovery branch is gone (a merged feature branch), the host loads `.lumpcode/` from its own worktree instead and logs a warning.

When the host finds its worktree missing (after a reboot), it creates it again at the same path from the pushed branch, or from the base branch when nothing was pushed, then copies the `envFiles` and runs the `refreshCommand`. `lumpcode clean` and the worker's own cleanups leave a followup's worktree and branch alone until it closes.

### Crashes and restarts

The worker checks the hosts every 30 seconds and starts a dead one again, after 5 seconds and up to 5 minutes between tries (back to 5 seconds after 10 minutes up). These are failures that it retries: an invalid config, a `followup` that throws, the 5-minute limit, an unhandled rejection, a killed process.

| Kept across a restart | Lost with the process |
| --- | --- |
| The record: contexts, results, `once` values, `state` | Timers, polling loops, in-memory variables |
| The worktree (created again if missing) | Ephemeral agent sessions |
| `'context'` sessions | Running agent and `shell` calls (killed) |
| Your external registrations (webhooks) | Listeners and `onClose` handlers, until `followup` registers them again |

- A config whose lump has no `followup` any more leaves the followup **dormant**: no host, worktree, sessions, `once` and `state` kept. Merge `followup` back and the worker starts it again once it sees the new commit. Removing `followup` is not a way to stop one: run `followup-close`.
- `disabled: true` on the lump does not stop running followups.
- `lumpcode stop`, `stop --force` and `restart` leave live hosts running. While the worker is stopped, nothing starts a dead host again and no merge is detected; the next `lumpcode start` catches up, and closes followups whose branch merged meanwhile.

### Logs

What a followup does (`log`, prompts, `shell`, `git`) is appended to its run's transcript, after a `--- followup started (pid …) ---` line: `lumpcode transcript --execution <id>`. Transcripts with a followup are kept while it lives. Host events (start, relaunch, close, failures) go to `worker.log` with the process `followup <id>`: `lumpcode worker-log --process followup`.
