# Memo: run parameters

Notes from the `orchestration-rearch` grilling on 2026-12-13. Not a requirements file: `manualReq` writes that later.

## Decided

- **Out of `orchestration-rearch`.** The rearch's `lumpcode run` keeps today's options only (`--contextName`, `--discoveryBranch`), and plans and executes alone (decision 7): it writes no discovery request, only its LumpExecution. New options are CLI flags of `run`, passed to its own planning and kept on its LumpExecution where the executor needs them.
- **Candidates**, as sketched during the rearch:
  - `--lumpVariables '<json>'`: override the lump's values for this run, with the `lean-api` spread rule (decision 7).
  - Several contexts in one run (`--contextName` repeatable, or a list). A reserved or finished context is skipped and reported.
  - `--group <id>`: fire a group by hand, as its cron would. A group without `cron` never fires until this exists.
  - `--no-push` on a worker: run without commit or push, for testing (from the `lean-api` regrilling on 2026-12-17, which removed `skipCommitAndPush` with no replacement option). Weak: the execution worktree is removed at the end, so only logs and transcripts remain; shared mode covers trying a lump on a laptop.

## Open questions

1. **Where `--lumpVariables` live after planning.** A LumpExecution has no `lumpVariables` field today; the executor reloads the config. The LumpExecution carries the override (a `run` writes no discovery request). `followup` later needs the same values.
2. **Validation with overrides.** The executor revalidates contexts with their current variables (`orchestration-rearch` 5b). With overridden `lumpVariables`, `contexts` may return other contexts: validate against the overridden values.
3. **Same names for the webhook.** A POST (`keep/webhook-trigger`) wants the same fields (contexts, `lumpVariables`). Share one shape between `run` options and the `info` of `webhook` requests.
4. **`--group` and weights.** A manual group fire is one cycle like a cron fire (weights, 4a): state whether it moves the group's `lastFiredAt` (probably not).
