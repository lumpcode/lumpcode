# Requirements: remove-steps / cli

| Field | Value |
| --- | --- |
| **Ticket** | `cli` · priority **21** · stages `impl` |
| **Depends on** | `recipes` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

`@lumpcode/cli`, `cli-types` and `cli-utils` stop using steps.

## Scope

- `workflow` is required in `LumpJsConfig`; `steps`, `prompt` and `registerCommands` leave the type.
- A config that still sets one of them: ignored, one warning per field, once per lump per process, in `run`, `lump-plan` and the daemon (messages in the umbrella's table). No `workflow`: invalid with `workflow is required.` One util owns the checks (`validateLumpJsConfigFields`); `getJsConfigFromLumpName` calls it.
- The CLI no longer builds `steps` for `runLump` nor calls `collectStepsForContext`.
- `lump-plan`: `run` (text and `--json`), the `--prompts` flag and `promptsByContext` are removed.
- Removed: `normalizeSteps`, `resolveSteps`, `preRegisterCommands` and the command-setup path only steps used, the steps transcript header, the 0.11 deprecation warning, `LumpJsConfigSteps`, the steps re-exports and `define*` helpers of `cli-types` / `cli-utils`.

## Out of scope

- JSON config code (`json-configs`).
- Core's step types and `stepIndex` (core tickets).

## Acceptance criteria

1. One test per removed field (warns, lump loads) and for a missing `workflow`.
2. `--prompts` is rejected by `lump-plan`.
3. `npm run check-types`, the CLI tests and `npm run test:e2e:ci` pass.
