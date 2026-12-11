# Requirements: remove-steps / docs

| Field | Value |
| --- | --- |
| **Ticket** | `docs` · priority **25** · stages `impl` |
| **Depends on** | `core-renames` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

Docs, website and memory describe one API.

## Scope

- Everything in the umbrella's "Docs updates" table.
- `DOCS/reference/migrate-0-12.md` with the steps section (steps as a workflow, each removed recipe and helper and its replacement, JSON as `config.ts`, `registerCommands` and `--prompts` removed); `agent-command-module` and lean-api add their sections later.
- Removed fields are described as ignored with a warning; a lump with no `workflow` and a JSON-only lump as invalid.

## Out of scope

- Backlog item history under `.lumpcode/lumps/**/backlogItems`.
- CHANGELOGs (written at release).

## Acceptance criteria

1. No doc mentions steps or JSON lump configs outside the migration page.
2. The website builds; old steps URLs redirect to the migration page.
