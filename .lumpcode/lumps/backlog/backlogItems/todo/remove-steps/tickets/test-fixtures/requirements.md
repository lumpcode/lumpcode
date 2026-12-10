# Requirements: remove-steps / test-fixtures

| Field | Value |
| --- | --- |
| **Ticket** | `test-fixtures` · priority **19** · stages `impl` |
| **Depends on** | — |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

Move every CLI test, shared fixture and E2E harness piece that runs a `config.json` or `prompt` / steps lump to a `config.ts` workflow lump, before anything is removed. No product change.

## Scope

- Shared fixtures: `writeLumpConfigJson` (deleted) and its consumers, `multiBranchFixtures`, the `lump-status` / `context-status` fixtures.
- E2E harness: `createE2eProject`, `createE2eAgentCommandModule`, `createE2eLoopMock` (its own loop becomes a workflow) and the scenarios that use them.
- One shared test helper writes runnable `config.ts` workflow lumps (`src/testing/runnableLumpConfigTs.ts`, `writeRunnableLumpConfigTs`); fixtures pass overrides as data.

## Out of scope

- Tests whose subject is steps or JSON loading (their tickets delete them): `jsConfigToRunLumpInput` steps cases, `lump-plan` prompts depth, `validateLumpJsonConfig`, `lump-create` JSON, the core step walk, recipes' step helpers.

## Acceptance criteria

1. Same assertions in meaning (contexts, pushes, statuses, argv).
2. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
