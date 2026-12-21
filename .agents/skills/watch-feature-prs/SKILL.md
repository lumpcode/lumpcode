---
name: watch-feature-prs
description: >-
  Watches the PRs a Lumpcode worker opens into feature/* branches while an
  umbrella's tickets run, reviews each one against its ticket, and merges it
  once its `ci` check passes. Use when the user wants the PRs of a running
  campaign reviewed and merged unattended, asks for a PR watcher, or will be
  away while the worker works through an umbrella.
---

# Watch feature PRs

A worker runs an umbrella's tickets on `feature/<umbrella>`: each stage pushes a `lump/...` branch and opens a PR into the feature branch, and the next stage starts only once that PR is merged. This skill keeps that chain moving: review each PR, merge it when `ci` passes, and notice when the worker stops producing PRs.

## Set up

1. Ask the user once, before starting, and only what blocks: which umbrellas (all PRs into `feature/*` by default), and whether you may merge without asking (the point of the skill; merging into `dev` or `main` is never part of it).
2. Pick a state folder in the session scratchpad. Write every PR already open or recently merged to `seen-prs.txt` (`gh pr list --state all --limit 5 --json number -q '.[].number'`), so only new ones are reported. Create an empty `pending-prs.txt` and a `watcher-notes.md`.
3. Run the loop in a fork of the session (the Agent tool with `subagent_type: "fork"`, in the background), so the conversation stays free. The fork inherits these rules; give it the state folder and the rules below in its prompt. The main session keeps everything outside GitHub (the worker host, rebuilds) and talks to the fork with SendMessage.

## The loop

Run `scripts/watch-prs.sh <stateDir> 580` in the foreground (Bash timeout 600000) and act on the line it prints, then run it again. `TIMEOUT` means nothing happened: run it again.

- **`NEW PR <n>`**: add `n` to `seen-prs.txt`. If the base is not `feature/*`, log it and leave it. Otherwise review it (below). If the review is clean, add `n` to `pending-prs.txt`.
- **`PR <n> ci: OPEN SUCCESS`**: merge with `gh pr merge <n> --merge`, remove `n` from `pending-prs.txt`, log it.
- **`PR <n> ci: OPEN FAILURE` or `CANCELLED`**: see Failures.
- **`PR <n> MERGED` or `CLOSED`**: someone else acted; remove it from `pending-prs.txt` and log it.

Append one line per action to `watcher-notes.md` (time, PR, what, why), so the user can read progress without asking.

## Review

Find the ticket from the head branch (`lump/<lump>/<umbrella>-<ticket>` or `..._testImpl`) and read its `requirements.md` and `expect.yml` (in `todo/` or, once moved by the PR, `completed/`), then the PR's `learnings.md`: its Gap, Review and Adjustments sections say what the agent did not do, found or changed. An acceptance criterion it could not run (an agent CLI not signed in, for example) is not met: tell the user before the feature goes to `dev`. Check a bug it claims against the code before you repeat it.

- **testImpl stage** (branch ends `_testImpl`): only tests, fixtures, test helpers and stubs that throw "not implemented" change. New cases are skipped until impl. CI skips tests on these PRs, so the agent's own verification in `learnings.md` (build, `check-types`, suites) is the only check: read it.
- **impl stage**: the diff does what `requirements.md` asks, with one owner per concern; no skipped test is left; run the acceptance criteria that are greps (`git grep` on `origin/<head branch>`) yourself.
- **umbrella completion PR** (branch `lump/<lump>/<umbrella>`): only the umbrella's `desc.yml` and `requirements.md` move to `completed/`, and `todo/<umbrella>/` ends empty.
- A PR the user or main session opened (not a ticket): merge it when told it is approved.

A real problem (a requirement missed, a behavior broken, a scope change nobody decided): do not merge; log it and tell the user. Things the ticket leaves to a later ticket (often `docs`) are not problems.

## Failures

Look at the failed job (`gh run view <run> --log-failed`, or the jobs API when that is empty).

- **No runner, no step ran** (a queued job that was cancelled): rerun once with `gh run rerun <run> --failed`.
- **A known flaky test the PR does not touch**: rerun once, log it, and tell the user it failed again: a test that keeps flaking deserves its own fix, not more reruns.
- **Anything else**: do not merge; log it and tell the user.

## The worker stops opening PRs

When a merge is not followed by the next PR within the usual time, read the worker's log (`lumpcode worker-log`, or `tail` its file: `worker-log` follows forever) for the feature branch.

The common cause on a campaign that changes the lump config format: the worker's CLI is older than the config on the feature branch, so the lump fails to load (`Either getContextListFn, contextMatchFn, or contextListJson must be provided`, `There is no default command for this workflow`) and planning finds nothing. The fix is to rebuild the worker's CLI from the feature branch tip and restart the worker (and run `lumpcode reset-presets` on the worker host when the branch changed shipped presets without bumping `package.json` `version`, since `ensurePresetCommandsInstalled` keeps existing files in `~/.lumpcode/commands/presets/<version>/`): ask the user the first time, as it changes a shared machine and makes lumps on other branches fail to load until the feature reaches them. Rebuild only after merges that change product code (impl stages); testImpl, types-only and docs merges need none. Put the CLI back on the integration branch once the feature is merged.

## Rules

- Merge only PRs whose base is `feature/*`. Never merge into `dev` or `main`, never `--admin`, never push, never edit the repo, never touch the worker host from the fork.
- A hold from the user wins over everything, but a merge already done stays done: when a hold arrives late, say so and leave reverting to the user.
- When the last ticket and the umbrella completion PR are merged, tell the user the feature → `dev` PR is theirs, and keep watching until told to stop.
- When told to stop, stop the background command and report every PR merged, held or rerun.
