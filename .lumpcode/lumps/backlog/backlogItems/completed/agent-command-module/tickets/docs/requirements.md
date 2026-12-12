# Requirements: agent-command-module / docs

| Field | Value |
| --- | --- |
| **Ticket** | `docs` · priority **24** · stages `impl` |
| **Depends on** | `module-type`, `result-variables` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions and its Docs updates table apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

The docs describe the shipped agent adapter: `AgentCommandModule<Options>`, per-call `options`, no `StepVariables`.

## Scope

- `DOCS/author/workflows.md` stays the one canonical section for session and call options (`model`, `extraArgs`, `options`, `timeoutMillis`, `label`, layered per top-level key); `agents.md` links to it.
- `DOCS/author/agents.md`: the custom command module in the new shape; preset permissions are `options.permissions` per call and `agentPermissions` in `lumpVariables` until `agent-config`.
- `DOCS/config/types.md`, `config/lump.md`, `reference/packages.md`, the core / cli-types / cli-utils READMEs: new type names, nothing removed left.
- `DOCS/reference/migrate-0-12.md`: one section each for the command module move, `permissions` → `options.permissions`, and `StepVariables` type arguments.
- Follow `.agents/memory/writing/`.

## Out of scope

- `migrate-0-11.md` (history).
- The `agent` config field (lean-api `docs`).

## Acceptance criteria

1. Grepping `DOCS` and the package READMEs finds no `CommandFn`, `CommandModule`, `StepVariables`, `stepVariables` or per-call `permissions` outside `migrate-0-11.md` and the migrate-0-12 "before" examples.
2. Every example matches the shipped types.
