# Memo: webhook trigger

Notes from a discussion on 2026-12-11, while preparing `lean-api`. Not a requirements file: `manualReq` writes that later.

## Decided

- **The trigger belongs to the group (formerly daemon), not the lump.** A group may have a webhook trigger beside cron. `lumpcode run` stays available to every lump. A lump never declares its trigger.
- **One shared server.** A small server listens for POST requests and writes `webhook` due items into the `orchestration-rearch` due queue (`queues/due/`) for a group or a lump, with optionally contexts, `lumpVariables`, and other data. "Daemon" became "group" in `orchestration-rearch`.
- **`contexts` keeps its name.** It always returns a list of contexts. The trigger is one more input: `ContextsInput` gains `trigger: 'cron' | 'run' | 'webhook'` and, for a webhook, `payload`, and the author returns the contexts for this trigger (for example, a context built from the payload). `entry` was considered and rejected: it mixes "which units of work" with "when".
- **Moved out of `orchestration-rearch` (2026-12-13).** The rearch builds the due queue and passes `trigger: 'cron' | 'run'` to `contexts`, nothing more. This item adds: (1) a `webhook` variant of `DueItem` (`trigger: 'webhook'` and its payload, shaped here; today `DueItem.trigger` is `'cron'` only, since `lumpcode run` writes no due item); (2) the server as a long-lived process kept by the supervisor (its lock folder `~/.lumpcode/workers/<project>/locks/webhook/`, its lines in `worker-log` as `webhook`); (3) a `webhook` field on group files beside `cron`; (4) `trigger: 'webhook'` and `payload` in `ContextsInput`. Overlap with `keep/run-parameters`: `--lumpVariables` and several contexts mean the same thing for a POST.
- **Nothing to change in `lean-api`.** `trigger` already exists (`'cron' | 'run'`, from `orchestration-rearch`, in `ContextsInput` with `lean-api`), so `'webhook'` and `payload` are added later without breaking anything.

## On top of the due queue (checked 2026-12-15)

Everything below is additive: no type, file or behavior of `orchestration-rearch` has to break.

- **Priority over cron.** The planner's batch order is `dueAt`, `groupId`, `cyclePosition`, so a webhook item (`dueAt` = now) would wait behind overdue cron items. This item adds a first sort key: the trigger (`webhook` before `cron`) or a `priority` field on `DueItem`.
- **Lump filter and `lumpVariables`.** The server writes due items only for the lumps the POST names. The payload (`lumpVariables`, contexts) travels on the `DueItem`, then the `LumpExecution` (both gain an optional field), then to the executor and `contexts`.
- **One `contexts` evaluation per payload.** `orchestration-rearch` decision 4 calls `contexts` once per lump × branch × trigger in a batch. Two webhooks with different payloads need one evaluation each, so each due item is filled from the planning queue of its own payload.
- **Coalescing stays cron-only.** A group's cron does not fire while its cron due items are queued or running (decision 3); webhook items are written whatever the cron cycle, and never hold the cron back.
- **Unchanged and reused:** `LumpTrigger` gains `'webhook'`; ids like `webhook-<group>-<random>` fit the id charset; files keep `version: 1` (new optional fields only).
- **Persisted contexts (checked 2026-12-24):** `LumpExecution` now persists the planned `Context[]` from discovery, so a webhook `DueItem` evaluates `contexts({ trigger: 'webhook', payload })` once at planning time and carries the resulting contexts straight into `runExecutor` without re-sourcing.

## Followup events use case (added 2026-12-24)

The same shared worker webhook server can also deliver events to live `followup` hosts, so one repository webhook (one URL, one provider secret such as GitHub `X-Hub-Signature-256`) can drive both:

- **Group triggers** (start new runs): e.g. GitHub `issues`, external CI, or manual POSTs writing `webhook` due items.
- **Followup events** (react on live runs):
  - **PR review comments (`prCommentsFollowup` / `listenPrComments`)**: GitHub `pull_request_review_comment` (and `issue_comment` / `pull_request_review`) wakes the PR's followup host in `<1 s` instead of 60 s polling.
  - **`prOrchestrator`**: GitHub `push` to `dev` wakes `prOrchestrator` right after a merge instead of waiting 5 min to detect conflicts.

### Kit & primitive shape to explore during specification
- Expose a generic subscription primitive on `FollowupInput` (e.g. `onWebhook(...)`) for any followup (`prOrchestrator`, custom webhooks).
- Keep one `listenPrComments` kit helper with a configurable delivery mode rather than separate helpers:
  - **poll** (default, zero-infra `git` + `gh` — works behind NAT / without public webhook setup),
  - **webhook** (instant `<1 s`, zero background polling; optionally with a single catch-up fetch on host startup since GitHub does not auto-retry failed deliveries during downtime),
  - **both / hybrid** (instant webhook wakeup + slow fallback poll, sharing the same `state` deduplication).

## Open questions

1. **Resuming after a crash.** A context that exists only in a webhook payload is lost if the run fails before the push: the next cron evaluation calls `contexts` with `trigger: 'cron'` and does not see it. Either this is intended (a webhook is a one-shot request and the caller sends it again), or the server keeps the request until the push, which looks like a store beside git and goes against the "marker commits are the only source of truth" rule. Leaning toward the first, documented.
2. **The same context name received twice.** The `LUMP:` marker already says `done` for that name, so a second POST does nothing. Probably intended, but it must be stated, especially when the POST carries other `lumpVariables`.
3. **`lumpVariables` in the POST.** Do they override the lump's values for this run (the same spread rule as reusing a lump, `lean-api` decision 7)? `followup` runs later in a detached host and needs them: probably through the workflow result's `variables`.
4. **The server itself.** Where it runs (one per worker, beside the dashboard?), how a request is authenticated (shared secret per group, or provider signature verification like GitHub HMAC `X-Hub-Signature-256` before fanning out to groups and followups?), and how `lumpcode run --context` lines up with a webhook that names a context.
5. **Followup routing & delivery.** How the webhook server routes events to interested live followup hosts (broadcast + JS filter vs declarative route/PR/branch filter) and how they are delivered (in-memory IPC such as Unix socket/loopback vs transient inbox file + signal).
