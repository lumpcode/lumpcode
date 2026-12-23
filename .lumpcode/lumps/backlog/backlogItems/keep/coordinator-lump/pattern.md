# Pattern: the coordinator lump

| Field | Value |
| --- | --- |
| **Status** | Pattern to keep possible, not a feature. Discussed 2026-12-18 |
| **Linked from** | `../../todo/lump-sessions/requirements.md` and `../../todo/followup/requirements.md` (moved to `completed/` when they land; the relative paths stay valid) |
| **Becomes** | The example [a coordinator per feature branch](../../../../../../packages/apps/cli/DOCS/author/followups.md#example-a-coordinator-per-feature-branch) in the followup guide, type-checked by `packages/recipes/src/kit/followupDocs.types.test.ts`. It uses `listFollowups` alone as the registration check (the followup record exists before the run's reservation ends) |

Every ticket refined from `lump-sessions` or `followup` must keep this pattern buildable with the APIs it ships. When a ticket changes one of the bricks below, update this file in the same change.

## The use case

Lumps push many branches, each reviewed by PR. An author wants one place that watches them and coordinates them toward merge with their own prompts and rules: which PR goes first, rebasing the others on it, fixing conflicts, merging the feature branch into `dev` when its PRs are in. Lumpcode gives the bricks and recommends; the merge itself is the author's code (a kit helper may do it). Lumpcode stays unlinked to any git host.

In this repo the natural scope is the backlog recipe's feature branches (`feature/<umbrella>`): one coordinator per feature branch, plus one global coordinator above them on `dev`. Feature branches are a convention of the `featureBacklog` recipe, not a Lumpcode concept: the pattern works for any set of branches a lump chooses.

## Why it lives in followup

A classic context is a unit of work: it runs once, gets its `LUMP:` marker, and its execution worktree is thrown away. A coordinator context is not: the work on a feature's PRs goes on until the feature is merged. Running it as a context on every tick would recreate its worktree and its agent conversation each time, and fight the execution worktree, which is meant to be disposable and one per context at a time.

So the run only sets up, and the long-lived work moves to the run's followup: a detached host that keeps the worktree and resumes the kept agent sessions, listens to changes (or runs a `setInterval`), and is closed by the author when the feature is merged.

## Shape

| Part | What it does |
| --- | --- |
| Discovery | The lump is discovered on `dev` and `feature/*` (the group's watched branches). One discovery line per branch. |
| `contexts` | On a `feature/<umbrella>` line: `[<umbrella>]` **only when that umbrella is not registered yet**, else `[]`. On `dev`: `['globalCoordinator']` under the same rule. Registered means: an entry in the coordinator's own JSON file, and (to heal after a crash that was not relaunched) a followup alive for `(lump, context)` in `followup-list --json` through the kit helper. |
| Work branch | One context per run, so the branch suffix is the context name: `lump/<coordinator>/<umbrella>`, and the worktree `.lumpcode/worktrees/lump/<coordinator>/<umbrella>/`, the same path for as long as the umbrella lives. Never pushed. |
| `workflow` | Setup, once per umbrella: creates the agent sessions with `lifespan: 'context'` (30 days without a prompt; pass a larger `maxIdleDays` when an umbrella can stay quiet longer), writes the umbrella's entry in the JSON file (while the run still holds the context's reservation, so two ticks cannot both set up), returns `push: false`. |
| `followup` | Gets `branch: undefined` (nothing pushed) and the handed-over worktree. Picks the sessions up by name, lists the lump branches and PRs of its umbrella, runs the author's prompts and rules on a listener or an interval, pushes through `git.push({ to })`. When the feature branch is merged, calls `close()`. Its `onClose` handler removes the umbrella's entry from the JSON file. |
| Restart | Closing a coordinator (`close()` or `followup-close <id>`) frees its sessions and worktree and removes its entry: on the next tick `contexts` returns the umbrella again and the setup runs again. |

The JSON file sits at a path shared by the whole worker (for example under the project root, gitignored), never at a path relative to a worktree: `contexts` runs in a discovery slot and `workflow` in the execution worktree, so each sees its own copy of the lump folder.

```ts
export default defineLump({
  contexts: async ({ discoveryBranch }) => {
    const umbrella = discoveryBranch === 'dev' ? 'globalCoordinator' : discoveryBranch.replace(/^feature\//, '');
    if (await isRegistered(umbrella)) return []; // own JSON file + kit followup-list helper
    return [{ name: umbrella }];
  },
  async workflow({ context, agent }) {
    const coordinator = await agent.session({ name: 'coordinator', lifespan: 'context', maxIdleDays: 365 });
    await coordinator.prompt(setupPrompt(context.name));
    await register(context.name);
    return { push: false };
  },
  async followup({ contexts, git, close, onClose }) {
    const [{ context, agent }] = contexts;
    onClose(() => unregister(context.name));
    const coordinator = await agent.session({ name: 'coordinator' });
    setInterval(async () => {
      if (await featureMerged(context.name)) return close();
      const prs = await listLumpBranches({ base: `feature/${context.name}` }); // kit, git provider preset
      if (!(await changedSinceLastLook(prs))) return;
      await coordinator.prompt(coordinationPrompt(prs)); // the author's rules
      await git.push({ to: `feature/${context.name}` });
    }, 5 * 60_000);
  },
});
```

The names `isRegistered`, `listLumpBranches`, `featureMerged` and the prompts are the author's code or kit helpers; the sketch shows the shape, not an API.

## The bricks it needs, and the decision that gives each

| Brick | Where |
| --- | --- |
| A session kept across runs and resumed by the followup | `lump-sessions` decisions 1, 3, 5, 11 (`lifespan: 'context'`, get or create by name) |
| Kept sessions freed when the coordinator closes | `lump-sessions` 8a, `followup` 6 |
| A followup for a run that pushed nothing, alive until closed | `followup` 1, 2, 7 |
| The worktree handed over even without a push, at a stable path | `followup` 15, `lump-sessions` 7 |
| `close()`, `onClose`, `followup-list`, `followup-close <id>`, the kit helper reading the list | `followup` 18, ticket `followup-commands` |
| Pushing to other branches (other lump branches, the feature branch) under the git lock | `followup` 10, ticket `git-input` |
| One context per run, so the work branch is `lump/<lump>/<context>` | Today's `lumpExecutionBranchSuffix` (`packages/apps/cli/src/utils/lumpBranchName/main.ts`): a change there breaks the stable path |

## Kit helpers (ideas, not scheduled)

- `listLumpBranches`: open lump branches with their lump, contexts and status from the markers (git only), joined with their PRs through a git provider.
- Git provider presets (GitHub, GitLab, Bitbucket, Azure DevOps) and a provider module the author can inject, as for `openPr` (`keep/factory-templates/tickets/open-pr-providers`).
- Backlog-recipe helpers, for example grouping lump branches by umbrella.
- A "nothing changed since the last look" check, so an interval does not prompt the agent for nothing.

## Limits

- **One worker.** The followup registry and the sessions are local to the worker that ran the setup; two workers on one project would each start a coordinator for the same umbrella. Several workers per project is a later topic.
- **Coordination, not code ownership.** When the coordinator changes another lump's branch, its commits are not markers: that lump's status is unchanged. The ownership rules (who may push what where) are the author's prompts.
- **Remote git through `git` only.** The presets keep remote git away from the agent; a custom agent command that lets its agent push or fetch does so outside the git lock, at its author's risk.
