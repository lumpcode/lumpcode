# Requirements: Remove the cursor preset and finish the grok preset

| Field | Value |
| --- | --- |
| **Backlog** | `remove-cursor-preset` · priority **19** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (presets, CLI, types, tests), `@lumpcode/cli-types` and `@lumpcode/cli-utils` (preset type re-exports), `@lumpcode/website` (install prompt, copy, SEO and tests), repo `.lumpcode/presetSmoke`, `.agents/` and `AGENTS.md`. `@lumpcode/core` and `@lumpcode/recipes` stay unchanged. |
| **Scope contract** | File-level paths and size estimates: [`expect.yml`](./expect.yml) |

## Problem statement and motivation

Cursor became Grok Build, and `grok` 2.0.21 was verified on this machine (signed in, headless flags, tools, no approval prompts). The `grok` preset shipped unlisted and still fails real use:

1. Grok's `-s/--session-id` only creates a UUID session and errors on reuse; every prompt in the preset passed it, so the second prompt of any session failed with `Session ID ... is already in use`.
2. Grok 2.0.21 emits `text`/`thought`/`tool_call` events with `data`, `toolName` and `rawInput`; the presenter parsed Cursor shapes, so live transcripts showed no assistant text or tools (the data survived only in raw history).
3. `0.11.0` shipped `cursor` without a deprecation warning, docs and scaffolds still point to it, and the successor is undocumented.
4. `cursor-agent` is still the separate legacy Cursor CLI (not a Grok Build entry point), so the removal is not skipped.

## Goals

1. The `grok` preset completes multi-prompt sessions and renders a useful live transcript from the real 2.0.21 `streaming-json` stream.
2. The `cursor` preset and its types/config are removed directly in 0.12.0, with an actionable load error and migration doc; custom project/global commands named `cursor` keep working.
3. Every coded default agent is `claude-code`; `grok` is listed and documented everywhere `cursor` was.
4. All affected tests and docs match the new behavior, and a real `presetSmoke` run with `grok` proves the flow end to end.

## Non-goals

- A deprecation window or a later release removal; 0.12.0 removes `cursor` directly.
- A Grok `configDir`/`grokHome` permission option; `cursorConfigDir` is removed with no replacement.
- Changing Grok's existing `--allowedTools`/`--disallowedTools` flags or option names.
- Touching `.lumpcode/lumps/ideasToBacklog` (`@cursor/sdk`), editor-only `.cursor/skills` paths, or CSS `cursor` properties.
- Changing `@lumpcode/core`, `@lumpcode/recipes`, or unrelated presets.
- Adding session-resume or presenter behavior to presets other than making the Claude Code helper async.

## User stories / use cases

1. As an operator running a `grok` lump with two prompts in one session, the first prompt creates the session and the second resumes it, and both show assistant text and tool lines in the live transcript.
2. As an operator whose 0.11 lump still sets `agent.command: 'cursor'` with no custom module, `lump-plan`/`run` fails naming `grok` and the migration doc.
3. As a repo with its own `.lumpcode/commands/cursor.ts` (or global override), my command still resolves and runs under the name `cursor`.
4. As a new user running `lumpcode lump-create` without a configured default, the stub uses `claude-code`; `setup` detects and proposes `grok` when it is on `PATH`.
5. As a reader of the docs, website or skill, `grok` is listed with its binary, model behavior and permissions, and the migration section explains the `cursor` change.

## Proposed behavior and UX

### Grok session flag

- Owner: `packages/apps/cli/src/presets/commands/utils/grokSessionExists.js`.
- Contract: `grokSessionExists(sessionId, env = process.env): Promise<boolean>` using `node:fs/promises`. Home is `env.GROK_HOME || ~/.grok`. True when either `$home/agent-host/sessions/<id>` or `$home/sessions/<encoded-cwd>/<id>` exists for some encoded cwd; false for empty/non-string id or missing folders.
- `grok.js` passes `--resume <sessionId>` when the helper is true, else `--session-id <sessionId>`. All other args stay unchanged.

### Grok live transcript

Owner: `packages/apps/cli/src/presets/commands/utils/presentGrokLine.js`, a stateful presenter created per command call and wrapped by `createNdjsonPresenter`. `presentCursorLine.js` is no longer imported.

| Event | Loud | Quiet |
| --- | --- | --- |
| `{ type: "text", data }` | Emit `data` raw (token chunks concatenate) | Same |
| `{ type: "tool_call", toolName, title, rawInput }` | Close an open text line with `\n` if needed, then `tool <toolName> <target>` | Close text line if needed; no tool line |
| `{ type: "end" }` | Close an open text line with `\n` if needed | Same |
| `{ type: "error", message }` | Emit the message as a line | Same |
| `thought`, `usage`, `available_commands`, `tool_call_update` | Ignored | Ignored |

Tool name uses `toolName`, else `title`. Target from `rawInput` in order: `file_path`, `target_file`, `path`, `target_directory`, `directory`, `command`, `cmd`, `pattern`, `url`; fallback `title`. No raw JSON frame reaches the transcript.

### Claude Code side fix

`claudeCodeSessionExists(sessionId, env = process.env): Promise<boolean>` moves to `node:fs/promises` with the same `CLAUDE_CONFIG_DIR || ~/.claude` lookup; `claude-code.js` awaits it when choosing `--resume` vs `--session-id`.

### Cursor removal

- Delete `cursor.js`, `presentCursorLine.js`, `resolveCursorConfigDir.js`, `CursorAgentPermissions`, `CursorPresetOptions`, `PresetOptionsByTag['cursor']`, and the `cli-types`/`cli-utils` re-exports.
- Remove `DEPRECATED_PRESETS`, `warnedPresets`, `resetPresetDeprecationWarnings`, the `logger` option on `getCommandPath`, and `CommandConfigPaths.logger`.
- Owner of the removed-preset text: `removedPresetMessage(command: string): string | undefined` exported from `getCommandPath/main.ts`, returning for `cursor` only:
  `The cursor preset was removed in 0.12.0: use command: 'grok' instead. See https://www.lumpcode.com/docs/reference/migrate-0-12`
- Resolution order is unchanged. `loadCommandModule` in `jsConfigToRunLumpInput` uses the message only when the resolved path does not exist; project/global `commands/cursor.*` still load normally, and unknown tags keep the generic failure.

### Defaults, setup and docs

- Coded defaults: `lump-create` `DEFAULT_STUB_COMMAND = 'claude-code'`, install-prompt template example `const COMMAND = 'claude-code'`, scaffold docs `agent: { command: 'claude-code' }`; `.lumpcode/templates/main.ts` already defaults to `claude-code`.
- Setup `AGENT_PRESETS` replaces the cursor row with `{ bin: 'grok', tag: 'grok', label: 'Grok Build' }`.
- Install prompt still detects what is on `PATH` and proposes it. Detected binaries/list include `grok` and map `grok` → `grok`; model guidance treats `grok` like `claude-code`/`opencode`/`codex` (blank means no model; `auto` suggested only for `copilot`).
- Generic docs, README and skill examples use `claude-code`; preset tag lists use `grok`.
- `DOCS/author/agents.md`: grok row with binary `grok` and model omitted when unset; permissions `sandbox`, `allowedTools`, `disallowedTools`; replace the Unattended Cursor section with a Grok `allowedTools`/`disallowedTools` example denying `Bash(git commit:*)` and `Bash(git push:*)`.
- `DOCS/reference/migrate-0-12.md`: add "The cursor preset becomes grok" (`agent: { command: 'cursor' }` → `agent: { command: 'grok' }`, custom cursor modules unaffected, `cursorConfigDir` gone; use `options.permissions` or `~/.grok/config.toml`) and add it to the migration prompt.
- Website agent lists, trust copy (`Grok Build --always-approve`), keywords and SEO facts use Grok Build; `AGENTS.md` and `.agents/memory` record verification/removal and the `claude-code` default; `presetSmoke` uses `agent: { command: 'grok' }` with no `auto` model.

## Technical approach

File-level scope and estimates are in [`expect.yml`](./expect.yml).

| Step | Area | What |
| --- | --- | --- |
| 1 | Grok preset | Add async `grokSessionExists`; wire `--resume`/`--session-id` in `grok.js`; rewrite `presentGrokLine` as a stateful real-event presenter; update preset tests and add `grokSessionResume.unit.test.ts`. |
| 2 | Claude helper | Convert `claudeCodeSessionExists` to `node:fs/promises`; await it in `claude-code.js`. |
| 3 | Cursor removal | Delete preset/helpers/types/exports; remove deprecation machinery and logger plumbing; add `removedPresetMessage` and the path-missing check in `loadCommandModule`; update type and loader tests. |
| 4 | Defaults and tests | Set `DEFAULT_STUB_COMMAND = 'claude-code'`; swap setup `AGENT_PRESETS` row; update setup/lump-create/install-preset/lump-plan and generic fixture tests to claude-code or grok as appropriate. |
| 5 | Docs, website, memory | Update DOCS, READMEs, skill/assets, migration section, website install prompt/copy/SEO/tests, `AGENTS.md`, `.agents/memory`, and `presetSmoke`. |
| 6 | Validation | Run build, typecheck and CLI/website tests; run a real temp-fixture `presetSmoke` grok check with two prompts. |

## Testing strategy

| Level | Coverage |
| --- | --- |
| Unit: grok session | `grokSessionResume.unit.test.ts` covers first prompt (`--session-id`), both session layouts (`agent-host/sessions/<id>` and `sessions/<encoded-cwd>/<id>`) choosing `--resume`, another id still creating, `GROK_HOME`, and missing folders. |
| Unit: presenter | `presentOutput.unit.test.ts` uses real 2.0.21 events: split text chunks concatenate, tool calls render/close lines only in loud, thoughts/usage/available_commands/tool_call_update are ignored, errors print, `end` flushes once, no raw frames. |
| Unit: presets/types | Remove cursor cases from `session.unit.test.ts`, `extraArgs.unit.test.ts` and `ensurePresetCommandsInstalled/unit.test.ts`; update `AgentOptionsOf.types.test.ts`, `LumpAgentConfig.types.test.ts` and `presetVariables.types.test.ts` for removed Cursor types and Grok options. |
| Unit: resolution | `getCommandPath/unit.test.ts` covers `removedPresetMessage`, custom cursor overrides still resolving, and no deprecation logger; `workflowConfig.unit.test.ts` covers the cursor load error and custom module loading. |
| CLI/website fixtures | Update setup/lump-create/lump-plan/reset-presets/npm-pack/install-prompt tests and dry-run fixture from cursor to claude-code or grok as specified in `expect.yml`. |
| Real smoke | In a temp git fixture with the repo nightly CLI, run `presetSmoke` (using `grok`) with two prompts: live transcript shows assistant text and tool lines, no approval prompt blocks, and both prompt headers show the same session prefix. |

## Docs updates

| Document | Change |
| --- | --- |
| `packages/apps/cli/DOCS/author/agents.md` | Grok row/permissions/example; generic examples claude-code; presets list grok. |
| `packages/apps/cli/DOCS/reference/migrate-0-12.md` | Cursor-to-Grok section and migration prompt step; generic 0.12 examples claude-code. |
| Other `DOCS/` pages, root/CLI/recipes/cli-utils READMEs, `.agents/skills/lumpcode/` | Generic examples claude-code; binary/tag lists include grok instead of cursor. |
| Website (`install-prompt.md`, `site.ts`, `structuredData.ts`, `generateSeoFiles.ts`) | Grok detection/mapping/model guidance, copy, keywords and SEO facts. |
| `AGENTS.md`, `.agents/memory/*` | Record grok verification/listing, cursor removal, claude-code default, Grok permissions/session behavior, `presetSmoke`. |

## Acceptance criteria

1. `grokSessionExists` is async and checks both session layouts under `GROK_HOME || ~/.grok`; `grok.js` uses `--resume` when a session exists and `--session-id` otherwise, with tests for a first prompt, both layouts, `GROK_HOME`, and another id.
2. The Grok presenter renders real 2.0.21 text, tool, error and end events as specified in loud and quiet, ignores the other event types, and no longer imports `presentCursorLine`.
3. `claudeCodeSessionExists` is async, `claude-code.js` awaits it, and the Claude resume tests pass.
4. The cursor preset files, Cursor types/exports, `cursorConfigDir`, deprecation machinery and `CommandConfigPaths.logger` are gone.
5. A lump with `agent.command: 'cursor'` and no custom override fails at load with the exact removed-preset line; a project/global `commands/cursor.*` override still loads; unknown tags keep the generic failure.
6. `DEFAULT_STUB_COMMAND` and the install-prompt template example are `claude-code`; setup detects `grok` with the Grok Build row; install prompt maps `grok` → `grok` and treats its model like claude-code/opencode/codex.
7. Generic docs/README/skill examples are `claude-code`; preset lists include `grok`; `agents.md` has the Grok table/permissions/allow-deny example; migration section and prompt step exist; website/SEO/trust copy, `AGENTS.md`, memory and `presetSmoke` are updated.
8. `npm run build`, `npm run check-types`, CLI tests and website tests pass; the real temp-fixture `presetSmoke` grok run shows text and tool lines with two prompts reusing the session id and no approval prompt.
