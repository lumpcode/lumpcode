# Requirements: The deepseek-harness preset

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **33** · type **feature** |
| **Status** | Pending implementation, after `lump-sessions` |
| **Depends on** | `lump-sessions` |
| **Packages** | `@lumpcode/cli` (presets, setup, types, tests), `@lumpcode/cli-types`, `@lumpcode/cli-utils`, `@lumpcode/website` (install prompt), `.agents/` (memory and skill), CLI docs. `@lumpcode/core` and `@lumpcode/recipes` stay unchanged; `lump-sessions` owns the session contract this preset implements. |
| **Contract** | [`../lump-sessions/requirements.md`](../lump-sessions/requirements.md) (D5, D14, D16, D17) and [`../lump-sessions/types.md`](../lump-sessions/types.md) (`AgentCommandModule`, `SessionRefInput`) |

## Problem statement and motivation

Lumpcode runs the CLI agent the operator already has. DeepSeek Harness (`dsh`, verified here at `0.2.2-rc.5`) is not a shipped preset, so a lump cannot set `agent: { command: 'deepseek-harness' }`. A custom command module would have to rediscover how to bootstrap a dsh session, how to adopt it on later prompts, and, after `lump-sessions`, where dsh stores a session so it can be found and deleted.

`lump-sessions` adds the preset session contract (`sessionExists`, `deleteSession`) and named context sessions that resume through it. The deepseek-harness preset is added after that group lands so it implements the contract from day one rather than being retrofitted.

## Goals

1. A lump with `agent: { command: 'deepseek-harness' }` runs dsh's one-shot headless profile, one process per prompt, and every prompt of one Lumpcode session resumes the same dsh session.
2. The preset satisfies the `lump-sessions` contract: `createSession`, `sessionExists`, `deleteSession`, plus `command` and `presentOutput`. Ephemeral cleanup, named context resumption, `session.delete()`, `session-delete` and the sweep work for dsh sessions.
3. Defaults are safe and unattended: the agent edits inside the branch workspace and never waits for a human approval; permissions are overridable through closed typed options.
4. `model` is unsupported in v1 and documented as owned by the dsh profile.
5. The live feed shows assistant text at both `loud` and `quiet`, and tool calls only at `loud`.
6. Setup detects `dsh` on `PATH`; docs, website install prompt, skill and memory list the preset, binary, model rule, permissions and session support.

## Non-goals

- Mapping `model` or provider to dsh. Headless has no `--model` flag, and a `--patch` overlay is not generated.
- Exposing launcher flags (`--patch`, `--from-default-profile`) or custom profile names. `extraArgs` are headless app options.
- Denying `git commit` / `git push` inside the preset. dsh has no per-command deny rule; the docs list dsh with the presets that rely on agent-side or workspace rules.
- Long-lived dsh processes, the SDK or ACP profiles, or interactive follow-ups.
- Changing other presets or the `lump-sessions` implementation.

## User stories / use cases

1. An operator sets `agent: { command: 'deepseek-harness' }` on a lump with two prompts in one session. The first prompt bootstraps a dsh session and runs; the second resumes the same dsh session and the dsh transcript continues it. The live feed shows assistant text and tool lines, with no approval prompt blocking the run.
2. An author opens a named `'context'` session. On the next run of the context at the same workspace path, `sessionExists` finds the dsh session and the prompt resumes it (`resumed: true`). At another path, or after `fresh: true`, a new dsh session replaces it.
3. A workflow ends, the author calls `session.delete()`, an operator runs `lumpcode session-delete`, or the sweep catches a dead owner or finished context. `deleteSession` removes the dsh session data; an unknown id resolves without error.
4. An author sets `options: { permissions: { permissionMode: 'danger-full-access' } }` or `addDirs`, or `outputDetail: 'quiet'`, and the types accept only the closed Dsh options.
5. `lumpcode setup` detects the `dsh` binary and proposes the `deepseek-harness` tag. The website install prompt lists `dsh`, maps it to the `deepseek-harness` tag, and treats model as blank (configured in the dsh profile).
6. A reader of the agents docs sees dsh's binary, model rule, permission options, live output and whether it denies git write.

## Proposed behavior and UX

### Preset identity and exports

Tag `deepseek-harness`, executable `dsh`, setup label `DeepSeek Harness`. The shipped file is `packages/apps/cli/src/presets/commands/deepseek-harness.js` (plain ESM, Node builtins and relative `./utils/` imports only), exporting:

| Export | Behavior |
| --- | --- |
| `createSession` | Bootstraps a new dsh headless session in `workspacePath` and returns its dsh session id. |
| `sessionExists` | File check of dsh's persisted session for `{ sessionId, workspacePath }`. |
| `deleteSession` | Removes that session directory; unknown id resolves. |
| `command` | Builds one `dsh headless` invocation for the prompt, with the given `sessionId`. |
| `presentOutput` | Parses `--json` NDJSON into the live feed (`loud` / `quiet`). |

### Session bootstrap

`createSession({ workspacePath })` runs, with `cwd` set to `workspacePath` and stdin ended (`execFileIgnoreStdin`):

```text
dsh headless --json -- "Respond with OK only."
```

It reads the opening `session` event line's `sessionId` (the same `BOOTSTRAP_PROMPT` bootstrap the other generated-id presets use, and the only way to obtain a persisted dsh session id). `model` is received but ignored. Missing id or a non-zero failure throws `Failed to create DSH session: ...`; parsing checks stdout, then the error's stdout/stderr like the sibling helpers. `maxBuffer` is 10 MiB.

### Prompt command

```text
dsh headless --json --session-id <sessionId> [...dshArgs] [...extraArgs] -- <prompt>
```

- `prompt` is trimmed first; a whitespace-only prompt returns `null`.
- `dshArgs` come from `resolveDshArgs({ agentPermissions })` below.
- `extraArgs` are the dsh **headless app** options, validated by `resolvePresetExtraArgs`, placed after the preset's own options and before `--`. Launcher flags are not supported.
- `--` ends option parsing before the task positional, so a prompt starting with `-` is task text.
- `model` is never passed.

### Permissions options

Defaults are always explicit, so a user's dsh profile or `DSH_PERMISSION_MODE` does not change an unattended lump:

| Option | Command flag | Default |
| --- | --- | --- |
| `permissions.permissionMode` | `--permission-mode <string>` | `workspace-write` |
| `permissions.approvalPolicy` | `--approval-policy ask\|never` | `never` |
| `permissions.addDirs` (string list) | repeated `--add-dir <path>` | none |

`permissionMode` is typed as a string so custom dsh preset names work; shipped names are `read-only`, `workspace-write`, `danger-full-access`. Empty or non-string values fall back to the default; `addDirs` entries are passed only when non-empty strings.

```ts
export type DshAgentPermissions = {
    /** `--permission-mode <preset>`. Default `workspace-write`. */
    permissionMode?: string;
    /** `--approval-policy <policy>`. Default `never`. */
    approvalPolicy?: 'ask' | 'never';
    addDirs?: readonly string[];
};

export type DshPresetOptions = {
    permissions?: DshAgentPermissions;
    outputDetail?: OutputDetail;
};
```

No option denies `git commit` or `git push`; dsh has no CLI rule for that.

### Live output

`createNdjsonPresenter` wraps a `presentDshEvent(event, outputDetail)` with no cross-line state:

| `--json` event | `loud` | `quiet` |
| --- | --- | --- |
| `text` (`text`, non-empty) | Emit the text, adding a trailing newline when missing | Same |
| `tool_call` (`tool`, `input`) | `tool <tool> <target>` | Ignored |
| `session`, `status`, `thinking`, `tool_result`, `final`, `error` | Ignored | Ignored |

The target is the first non-empty string in `input` from `file_path`, `path`, `filePath`, `command`, `cmd`, `pattern`, `url`. `final` is ignored because its text repeats committed `text` events; `error` is ignored because the presenter's text fallback already shows the `dsh:` stderr line. Raw NDJSON stays in history and raw command output.

### Session storage helpers

dsh has no session-delete CLI, so both helpers read and remove its files directly. They resolve the dsh home like dsh does: `$DSH_HOME` when non-blank, else `~/.dsh` (tilde-expanded), and storage under `sessions/`. The session directory mirrors dsh's path rules from `@deepseek-ai/dsh-session-persistence-jsonl` (`format.ts`):

- Project key: `projectKey(cwd)` where `cwd` is the realpath of `workspacePath`. Separators `/`, `\`, `:` collapse to one `-`; unsafe code units escape as `~XXXX` (uppercase hex); leading `-` is stripped (or `root`); the slug is capped at 251 characters and wrapped in `--...--`.
- Session segment: `encodeSegment(sessionId)`: `.` -> `~002E`, `..` -> `~002E~002E`, safe `[A-Za-z0-9._-]` units stay literal, every other unit (including `~`) becomes `~XXXX`.
- Full path: `<dshHome>/sessions/<projectKey(realpath(workspacePath))>/<encodeSegment(sessionId)>/`.

`sessionExists({ sessionId, workspacePath })`:

- False for missing/empty/non-string `sessionId` or `workspacePath`, a missing workspace, a missing project or session directory, or a session directory with no canonical dsh log file (a file matching `session.jsonl`, `session.jsonl.zstd`, or `session.v<N>.jsonl` / `.jsonl.zstd`; a lone `session.lock` is not a session).
- True when that directory contains a canonical log file.
- Other filesystem errors throw.

`deleteSession({ sessionId, workspacePath })`:

- Recursively removes that session directory (`recursive`, `force`). An unknown id, missing workspace or missing directory resolves without error.
- Never removes the project directory or sibling sessions.
- Other filesystem errors throw.

Both accept the `SessionRefInput` shape only; storage locations come from the agent's environment, not prompt options. They make no CLI calls, so no 30-second CLI timeout applies. Resume after a recreated worktree at the same path is expected to work because dsh records the cwd in the session header and keys storage by the realpath'd workspace. It is verified in a real run and recorded in the docs resume table.

### Types, setup and wiring

- `DshAgentPermissions` and `DshPresetOptions` in `packages/apps/cli/src/types/PresetOptions.ts`, `PresetOptionsByTag['deepseek-harness'] = DshPresetOptions`, re-exported from `@lumpcode/cli-types`, `@lumpcode/cli-utils` and `packages/apps/cli/cli-utils/src/presets/index.ts`.
- The tag is `deepseek-harness`; types and helper files keep the `Dsh` / `dsh` names. `AGENT_PRESETS` in `packages/apps/cli/src/commands/setup/main.ts` gains `{ bin: 'dsh', tag: 'deepseek-harness', label: 'DeepSeek Harness' }`.
- `packages/apps/cli/package.json` keywords include `deepseek-harness`.

## Technical approach

New files under `packages/apps/cli/src/presets/commands/`:

| File | Role |
| --- | --- |
| `deepseek-harness.js` | Preset exports: `createSession`, `sessionExists`, `deleteSession`, `command`, `presentOutput`. |
| `utils/createDshSession.js` | Runs the headless JSON bootstrap in `workspacePath` and returns the parsed id, throwing `Failed to create DSH session: ...`. |
| `utils/parseDshSessionId.js` | Finds the first NDJSON `session` event with a non-empty string `sessionId`. |
| `utils/resolveDshArgs.js` | Maps `agentPermissions` to `--permission-mode`, `--approval-policy` and repeated `--add-dir` with the defaults above. |
| `utils/presentDshLine.js` | Stateless `presentDshEvent` for `text` and loud `tool_call`. |
| `utils/dshSession.js` | Dsh home resolution, `projectKey` / `encodeSegment` ports, `dshSessionExists` and `deleteDshSession`. |

Preset files are shipped files (`// PRESET COMMAND : DO NOT MODIFY THIS FILE`) and helpers stay plain ESM with Node builtins only. The item runs after `lump-sessions`, so it uses the final `AgentCommandModule` (`sessionExists` / `deleteSession` copied by the loader) and the registry/deletion flows without changes of its own.

## Testing strategy

| Level | Where | Proves |
| --- | --- | --- |
| Unit: command | `presets/commands/session.unit.test.ts` | Mocked `createSession` id; `deepseek-harness` argv with default permission flags, custom `permissionMode` / `approvalPolicy` / `addDirs`, `extraArgs` before `--`, ignored `model`, whitespace prompt returns `null`; lifecycle export check. |
| Unit: extraArgs | `presets/commands/extraArgs.unit.test.ts` | `extraArgs` placed before `-- <prompt>`, rejects non-string arrays, ignores `lumpVariables.extraArgs`. |
| Unit: args | `utils/resolveDshArgs.unit.test.ts` | Defaults, overrides, empty/non-string fallbacks, `addDirs` filtering and order. |
| Unit: presenter | `presets/commands/presentOutput.unit.test.ts` | Real `--json` event shapes: text at both levels with newline handling, tool line only at loud with target extraction, no line for session/status/thinking/tool_result/final/error, no raw JSON. |
| Unit: parser/bootstrap | `utils/parseDshSessionId.unit.test.ts` and a fake `dsh` on `PATH` (or mocked exec) for `createDshSession` | Opens from `--json` stream, ignores non-session lines, skips malformed lines, returns first id, throws on missing id / failure with `Failed to create DSH session:` and passes `headless --json -- Respond with OK only.` with cwd. |
| Unit: session storage | `utils/dshSession.unit.test.ts` (and preset exports in `session.unit.test.ts`) with temp `DSH_HOME` in `os.tmpdir()` | `sessionExists` true for canonical log, false for unknown / empty / missing / lock-only, realpath'd workspace and encoded ids; `deleteSession` removes only that session dir, unknown resolves, leaves siblings; failure throws. No test reads the user's real `~/.dsh`. |
| Types | `presetVariables.types.test.ts`, `LumpAgentConfig.types.test.ts`, `AgentOptionsOf.types.test.ts` | Closed Dsh options, bad `approvalPolicy` rejected, tag maps to `DshPresetOptions`, exports from `lumpcode`, `cli-types`, `cli-utils` match. |
| Install/setup | `ensurePresetCommandsInstalled/unit.test.ts`, setup tests | `deepseek-harness.js` listed as a preset command; setup selects `deepseek-harness` when the binary is found. |
| Real smoke | Manual on a machine with `dsh` 0.2.2-rc.5 | Bootstrap plus two prompts in one session, live feed shows text/tool lines; remove and recreate the worktree at the same path and resume the session; record the deepseek-harness row and result in the docs resume table (and run `presetSmoke` with `command: 'deepseek-harness'` locally). |

## Docs updates

| Document | Change |
| --- | --- |
| `packages/apps/cli/DOCS/author/agents.md` | Tag list, shipped presets table (`deepseek-harness` binary `dsh`, model omitted / comes from the dsh profile), model rule, git-write note, permissions options row, live output note, session support and resume table row. |
| `packages/apps/cli/DOCS/config/lump.md` | Tag list includes `deepseek-harness`. |
| `packages/apps/cli/DOCS/reference/troubleshooting.md` | Binary list includes `dsh`. |
| `packages/apps/cli/DOCS/start/first-pr.md` | Agent examples mention `deepseek-harness` where they list presets. |
| `packages/apps/website/app/assets/install-prompt.md` | Supported CLI list and `command -v` checks include `dsh`; mapping `dsh` -> `deepseek-harness`; model guidance treats deepseek-harness as blank (profile-configured). |
| `.agents/skills/lumpcode/SKILL.md` | Preset list includes `deepseek-harness`. |
| `.agents/memory/domain/commands-and-presets.md`, `.agents/memory/ontology/command.md` | deepseek-harness preset behavior: bootstrap session, unsupported model, permission defaults, presenter, `sessionExists` / `deleteSession` storage rules. |

Do not hand-edit `packages/apps/website/public/docs`; regenerate or let the website build produce it if the repo requires it.

## Acceptance criteria

1. `agent: { command: 'deepseek-harness' }` resolves to the shipped preset; `lump-plan` and a run use `dsh headless --json --session-id ... -- <prompt>` with no model flag.
2. A session's first prompt bootstraps a dsh session through `createSession`; later prompts of the same Lumpcode session pass that id and continue the same dsh conversation.
3. Default runs use `--permission-mode workspace-write --approval-policy never`; `permissionMode`, `approvalPolicy` and `addDirs` override them as specified.
4. `sessionExists` and `deleteSession` match dsh's on-disk layout under `$DSH_HOME` or `~/.dsh`, with unknown ids resolving, stale/invalid storage returning false, and no other session or project directory removed.
5. A named context session resumes after its worktree is removed and recreated at the same path (`resumed: true`), verified in a real run and written in the docs resume row.
6. The live feed matches the loud/quiet event table; `final` and `error` do not duplicate text already shown.
7. Types, setup detection, docs, website install prompt, skill and memory list the preset, and `npm run check-types` plus the CLI unit/type tests pass.
