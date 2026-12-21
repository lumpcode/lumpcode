# Learnings

## Expected

`desc.yml`, `requirements.md` (D1 to D18) and `types.md`: every agent session Lumpcode creates is recorded and deleted when its life ends, a session can be named and kept for its context, and nothing user-written runs in the long-lived worker. Five tickets, all `[impl]`: `named-sessions`, then `preset-sessions` and `session-sweep`, then `session-commands`, then `docs`.

## Landed

On `feature/lump-sessions`, each by its own PR: #588 `named-sessions`, #589 `preset-sessions`, #590 `session-sweep`, #591 `session-commands`, #592 `docs`, #593 the move to `completed/`. Then two direct commits: `e2e44aab` (Codex and OpenCode sessions created in the workspace, OpenCode 2.x) and `8581d91e` (resume results). Each ticket's `learnings.md` has its files and review.

## Gap

- **A replaced context session stays `'context'`.** The spec gave the replacement the call's lifespan, so a followup calling `agent.session({ name })` from another workspace path would have turned a long-lived session into an ephemeral one. D3 and D5 now state the landed rule.
- **Deletion runs one child per discovery branch**, not one child for all records: Node caches a `.js` module by path, and one slot serves several branches. `session-delete` still runs inline in one process, so a `.js` project command whose `deleteSession` differs between branches may run the first branch's version. Accepted.
- **When the discovery branch is gone from origin**, deletion falls back to global commands and presets (D13 did not say).
- `session-list --json` puts the records in `data` of the CLI's `{ messages, data }` envelope, and `IDLE` is a bare number.

## Adjustments

- `lifespan` replaced `keep` and `resume`: one option says how long a session lives, and opening a name gets or creates it. `fresh: true` starts over.
- The newest session wins a context name. A handle whose record is gone continues through `createSession`, never with its old id: agents that pick their own ids cannot recreate one.
- Ephemeral names belong to their scope, so a workflow and its followup can both use `'default'`.
- The raw `sessionId` input was removed with no mitigation, because no `vX.Y.Z` release had shipped it (rule now in `code-conventions/build-and-release.md`).
- All ticket specs were written up front with `requirements.md` and `expect.yml`, no `expect-test.yml` and no `testImpl` stage. All six PRs passed `ci` first time.
- The acceptance criterion "resume verified per preset" was not met at merge: the worker's machine had only `claude` signed in. The real runs afterwards found the wrong-folder bug.
