# Packages

`lumpcode` is the one package you install and import. It gives you the `lumpcode` command and exports the whole authoring library from its root:

```bash
npm i -g lumpcode
```

```ts
import { defineConfig, retryUntilGreen } from 'lumpcode'
import type { LumpJsConfig } from 'lumpcode'
```

## Where an import comes from

With only the global install, a lump that imports `lumpcode` runs in any repo, on a laptop or a worker clone, with no `package.json` or `node_modules`.

| Import | Comes from |
| --- | --- |
| `lumpcode` | The project's copy when it has one, else the copy installed with `lumpcode` |
| `@lumpcode/recipes`, `@lumpcode/cli-utils`, `@lumpcode/cli-types`, `@lumpcode/core` | The project only. Without a project copy the lump fails to load and the error says to import from `lumpcode` instead |
| Any other npm package | The project only. Add it to `package.json` and run `npm install` on every clone that runs the lump |

To pin a version for one project, install it there:

```bash
npm i -D lumpcode
```

The project's copy then wins, and `npx lumpcode` runs the CLI of that same version.

`lump-plan` prints one line per Lumpcode package a lump imports, with its version and source:

```text
authoring: lumpcode 0.12.0 (installed with lumpcode)
authoring: @lumpcode/cli-utils 0.11.0 (project)
```

`lump-plan --json` has the same list in `authoringPackages`. When a project copy's version differs from the CLI's, `lump-plan` and `run` print a warning and a worker writes it to its log. The lump still runs. What to do: [Troubleshooting](troubleshooting.md#version-warning-from-lump-plan-or-run).

## Editor types

Your editor type-checks lumps without a project install:

| Path | Commit | Written by |
| --- | --- | --- |
| `.lumpcode/tsconfig.json` | yes | `setup` and `lump-create`, only when the file is missing. Never changed after that, so you can edit it. |
| `.lumpcode/.types/` | no, gitignored | `setup`, `lump-create`, `lump-plan` and `run`, rewritten when the CLI version changes |

`.lumpcode/tsconfig.json` points `lumpcode` at the project's `node_modules` first, then at `.lumpcode/.types/`. A fresh clone gets its types from the next `lump-plan` or `run`. No root `tsconfig.json` or `package.json` is needed.

## Building blocks

`lumpcode` depends on these packages at its own exact version. They stay published. Importing one directly needs it installed in the project.

| Package | Role |
| --- | --- |
| [`lumpcode`](https://www.npmjs.com/package/lumpcode) | The `lumpcode` command and the whole authoring library. What you install and import. |
| [`@lumpcode/cli`](https://www.npmjs.com/package/@lumpcode/cli) | The CLI runtime that the `lumpcode` command runs. Installed alone, it gives no `lumpcode` import. |
| [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils) | `defineConfig`, `defineCommand`, the other `define*` helpers, the config types (`AgentCommandModule`, `AgentCommandInput`, …) and the preset types (`<Preset>PresetOptions`, …). Exported by `lumpcode`. |
| [`@lumpcode/recipes`](https://www.npmjs.com/package/@lumpcode/recipes) | [Recipes](../author/recipes.md) (`featureBacklog`, `backlog`, …) and the kit (`retryUntilGreen`, `openPrPostTeardown`, …). Exported by `lumpcode`. |
| [`@lumpcode/cli-types`](https://www.npmjs.com/package/@lumpcode/cli-types) | Config types only. `cli-utils` re-exports them. |
| [`@lumpcode/core`](https://www.npmjs.com/package/@lumpcode/core) | The engine behind the CLI. Not meant for direct use in lumps. |
