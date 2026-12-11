# Requirements: remove-steps / json-configs

| Field | Value |
| --- | --- |
| **Ticket** | `json-configs` · priority **22** · stages `impl` |
| **Depends on** | `cli` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

JSON lump configs are removed.

## Scope

- A lump folder with `config.json` and no `config.ts` / `config.js` is invalid with the umbrella's JSON message; `getJsConfigFromLumpName` owns the check. A `config.json` beside a TS / JS config is ignored, as today.
- Delete the JSON loader, `jsonConfigToJsConfig`, `validateLumpJsonConfig`, `LumpJsonConfig`, `LumpJsonConfigStep` and `lumpConfig.schema.json`, its entry in the website's `nuxt.config.ts`, its `llms.txt` line and its path in `.github/workflows/deploy-website.yml`.
- `lump-create --config` accepts `ts` and `js` only; `setup`'s existence check stops looking for `config.json`.

## Out of scope

- `contextListJson` (lean-api).
- The project, local and daemon JSON schemas.

## Acceptance criteria

1. A JSON-only lump fails `run` / `lump-plan` and is skipped by the daemon with the message.
2. `npm run check-types`, the CLI tests and `npm run test:e2e:ci` pass.
