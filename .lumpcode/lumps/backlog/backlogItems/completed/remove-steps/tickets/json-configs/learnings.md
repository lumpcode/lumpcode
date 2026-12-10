# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect.yml` (no `testPlan.md`; the umbrella `remove-steps/requirements.md` holds the messages): a lump folder with `config.json` and no `config.ts` / `config.js` is an invalid config with `JSON lump configs were removed in 0.12.0: rewrite config.json as config.ts. See https://www.lumpcode.com/docs/reference/migrate-0-12`, checked in `getJsConfigFromLumpName`, so `run` and `lump-plan` fail and the daemon skips it. A `config.json` beside TS / JS stays ignored. Delete the JSON loader, `jsonConfigToJsConfig`, `validateLumpJsonConfig`, `LumpJsonConfig`, `LumpJsonConfigStep`, `lumpConfig.schema.json` and its website publication (`nuxt.config.ts`, the `llms.txt` line, the `deploy-website.yml` path). `lump-create --config` accepts `ts` / `js` only; `setup`'s existence check ignores `config.json`. Validation: `check-types`, CLI tests, `test:e2e:ci`.

## Landed

Working tree, no marker commit yet. `npm run check-types`, the CLI tests (189 files, 1472 tests) and `npm run test:e2e:ci` (11 files, 50 tests) pass.

- Loader: `packages/apps/cli/src/utils/getJsConfigFromLumpName/main.ts` exports `JSON_LUMP_CONFIG_REMOVED` and returns it when only `config.json` exists; the no-config message is `No config.ts or config.js in <dir>`; the JSON branch is gone (−17 / +7, estimate −16 / +8).
- Deleted: `utils/jsonConfigToJsConfig/{main,index}.ts`, `utils/validateLumpJsonConfig/{main,index,unit.test}.ts`, `types/LumpJsonConfig.ts`, `types/LumpJsonConfigStep.ts`, `schemas/lumpConfig.schema.json`, the `json-ts-hooks/config.json` fixture; re-exports dropped from `utils/index.ts`, `types/index.ts`, `cli-types/src/types.ts`.
- `commands/lump-create/main.ts`: `normalizeConfigFormat` returns `Success | Failure`, used by the schema refine and the handler; `--config json` fails with `JSON_CONFIG_REMOVED` (`JSON lump configs were removed in 0.12.0: --config accepts ts (the default) or js.`) and writes nothing; `defaultStubLinesJson`, `JSON_CONFIG_DEPRECATED` and the json branches removed; `CONFIG_FILE_NAMES` is js / ts.
- `commands/setup/main.ts`: `CONFIG_FILE_NAMES` is js / ts.
- Messages: `resolveTargetLumpNames/main.ts`, `lump-status/main.ts` say `config.ts or config.js`.
- Website: `nuxt.config.ts`, `seo/generateSeoFiles.ts`, `.github/workflows/deploy-website.yml` drop the schema.
- Tests: `getJsConfigFromLumpName/unit.test.ts` (G5 message, new G5b JSON-only), `lump-plan/workflow.unit.test.ts` (JSON-only fails in text and `--json`), `discoverLoadableLumpNames/unit.test.ts` (JSON-only skipped with the message), `validateDaemonLaunch/unit.test.ts` (message), `lump-create/unit.test.ts` (`--config json` fails; duplicate seeds `config.ts`), `setup/testing/jsTsStubs.unit.test.ts` (the existing-config seed is `config.ts`), `setup/testing/resume.unit.test.ts` (a JSON-only lump folder does not count: setup writes `config.ts` beside it), `typedVariables.types.test.ts` (A3 and the JSON half removed), `tsHooks.unit.test.ts` (J6 removed), `workflowConfig.unit.test.ts` (schema and two JSON cases removed), `e2e/ts-config-scenarios.test.ts` (TS-S3 removed), `e2e/harness/createE2eProject.ts` (`configJson` and the `json` kind removed).

## Gap

- `commands/run/unit.test.ts` (not in `expect.yml`): one new case, a JSON-only lump fails `run` with the removal message before pre-flight. Added because acceptance criterion 1 names `run` and TS-S3, the only `run` coverage of a JSON lump, was deleted.
- `lump-create/unit.test.ts` also dropped `writes a json stub that no longer loads` (the scope named only the "still writes config.json" case); the new `--config json` failure case replaces both. Net −30 / +8 against −18 / +12.
- `lump-create/main.ts` landed −35 / +19 against −26 / +6: `normalizeConfigFormat` became a `Success | Failure` shared by the Zod refine and the handler, because tests call the handler without the schema.
- The new setup case ("only config.json does not count") landed in `setup/testing/resume.unit.test.ts`, not `jsTsStubs.unit.test.ts` as scoped (−9 / +5 there, against −6 / +20). In `jsTsStubs`, a seeded `project.json` + `local.json` with no TS / JS lump sends setup down the existing-project flow, which that file does not mock, and the file hung the whole CLI run. `resume.unit.test.ts` mocks that flow (`seedExisting({ lump: false })`).
- `ajv` stays in `packages/apps/cli/package.json` though no CLI source imports it now; removing it (and the lockfile change) is follow-up.
