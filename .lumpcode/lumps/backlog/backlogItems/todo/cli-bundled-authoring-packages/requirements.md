# Requirements: `lumpcode` is the one package for the CLI and the library

| Field | Value |
| --- | --- |
| **Backlog** | `cli-bundled-authoring-packages` · priority **21** · type **feature** (taken out of the `factory-templates` umbrella, parked in `keep/`, on 2026-12-08) |
| **Status** | Pending implementation. Decided 2026-12-03; facts checked against the code and revalidated on 2026-12-08. Narrowed on 2026-12-08: only `lumpcode` comes with the global install; `@lumpcode/*` imports keep needing a project install |
| **Depends on** | `drop-sea-binaries` (one Node runtime, esbuild JS API only) |
| **Packages** | `lumpcode` (`packages/apps/cli-meta`: library entry, exact dependencies, `LUMPCODE_LIBRARY_DIR` in `bin`, README). `@lumpcode/cli` (primary: `utils/transpileTypeScriptToCachedMjs`, one new util, `lump-plan`, `run`, the daemon log, `setup`). `@lumpcode/cli-types` (public typings without `zod`). `scripts/set-npm-versions.mjs` (exact internal versions). `@lumpcode/core`, `cli-utils` and `recipes` stay unchanged. |

## Problem statement and motivation

TypeScript is the documented way to write a lump, and templates and recipes import `@lumpcode/recipes` and `@lumpcode/cli-utils`. Today those imports only work when the project installed the packages. Verified on CLI 0.10.1 in a repo with only `.py` files and `.lumpcode/`:

| `config.ts` imports | Result |
| --- | --- |
| a relative `.ts` file, `node:fs`, TypeScript types | runs |
| `import type { LumpJsConfig } from '@lumpcode/cli-utils'` | runs (type imports are erased) |
| `import { retryUntilGreen } from '@lumpcode/recipes'` | `ERR_MODULE_NOT_FOUND: Cannot find package '@lumpcode/recipes' imported from .lumpcode/.cache/transpile/<hash>/<mtime>/out.mjs` |

1. A Python, Go or Java repo needs a `package.json` and `node_modules` only to run a lump.
2. A worker clone fails until someone runs `npm install` there.
3. `setup` asks to install the packages, and the install prompt runs `npm install --save-dev @lumpcode/cli-utils @lumpcode/recipes`.
4. Without `node_modules`, the editor reports `Cannot find module` and gives no autocomplete.
5. The published `cli-types` typings import `zod`, which is not one of its dependencies.
6. Users meet five package names (`lumpcode`, `@lumpcode/cli`, `cli-utils`, `recipes`, `cli-types`) and must keep the CLI and the library versions in step themselves. An old CLI with newer recipes fails (`At least one prompt or step must be provided`).

## Goals

1. With only `npm i -g lumpcode`, a lump that imports `lumpcode` runs, in any repo, on a laptop or a worker.
2. A project that installed `lumpcode` or a `@lumpcode/{recipes,cli-utils,cli-types,core}` package runs its own copy. `@lumpcode/*` imports work exactly as today: through the project install only.
3. The operator sees which copy and version each import uses, and is warned when the project's version differs from the CLI's.
4. Editors type-check lumps when the project's `node_modules` has no `lumpcode`: no `package.json`, a `package.json` without `lumpcode`, or a clone before `npm install`.
5. `setup` never installs a package.
6. `lumpcode` is the one package users install and import: it provides the `lumpcode` command and exports the whole authoring library (`import { defineConfig, retryUntilGreen } from 'lumpcode'`). Installing it pins the CLI and the library to one version.
7. `@lumpcode/cli` stays the runtime: it depends on `@lumpcode/core` only, never on `cli-utils`, `recipes` or `cli-types` (decided 2026-12-03).

## Non-goals

- Serving `@lumpcode/*` imports from the global install (decided 2026-12-08). Users import from `lumpcode`; a `@lumpcode/*` import needs the package in the project, as before this item, and fails with a message that says so. Before this item those imports already required a project install, so nothing that runs today stops running.
- Providing any other npm package. Those keep needing a project install.
- Changing recipe, kit or `cli-utils` APIs.
- A library fallback for `npm i -g @lumpcode/cli` installed alone. It still runs lumps whose imports the project can resolve; otherwise the error says to install `lumpcode`.
- Merging or unpublishing the scoped packages. `@lumpcode/*` stay published and importable.
- Subpath entries such as `lumpcode/recipes`. The root exports everything.
- A `lumpcode upgrade` command. Upgrades happen outside the CLI (`npm i -g`, a Node version switch, a worker image), and `.lumpcode/.types/` is gitignored, so each repo needs a per-command version check anyway (see Editor types); that check also covers upgrades.
- Writing a `package.json`, a root `tsconfig.json` or `node_modules` into the user's repo.
- Template scaffolding (`ts-default-scaffolding`).
- Changing this repo's own imports. Lumpcode dogfoods itself on the latest workspace versions: `.lumpcode/templates/main.ts` and the repo lumps keep importing `@lumpcode/cli-utils` and `@lumpcode/recipes`, which resolve from the workspace links like any project install. The docs, scaffolds and examples for users import from `lumpcode`.

## User stories / use cases

1. As a Python team, I run `npm i -g lumpcode`, write a lump that imports `featureBacklog` from `lumpcode`, and `lumpcode run` works with no `package.json`.
2. As an operator, I `npm i -g lumpcode` on a fresh worker clone and `lumpcode start` runs my recipe lumps without `npm install`.
3. As a JavaScript team that pinned `@lumpcode/recipes@0.9.0`, my lumps keep using 0.9.0, and `lump-plan` tells me the CLI ships 0.10.1.
4. As a lump author with no `node_modules`, my editor autocompletes `featureBacklog({…})`.
5. As an author who imports `lodash` in a lump, the error tells me to install it in the project.
6. As a JavaScript team, I `npm i -D lumpcode` and get a CLI and a library that always match.
7. As an author who imports `@lumpcode/recipes` with no project install, the error tells me to import from `lumpcode` or add the package to the project.

## Proposed behavior and UX

### The `lumpcode` package

| Part | Content |
| --- | --- |
| `bin` | Unchanged: `lumpcode` spawns `@lumpcode/cli`. |
| `main` / `exports["."]` with `types` | `export * from '@lumpcode/cli-utils'` and `export * from '@lumpcode/recipes'`. No other entry point. |
| `dependencies` | `@lumpcode/cli`, `@lumpcode/cli-utils`, `@lumpcode/recipes`, each at the exact release version (no `^`). |
| README | Install and import `lumpcode`. The scoped packages are listed as building blocks. |

The two re-exported packages share no export name today (27 in `cli-utils`, 103 in `recipes`, checked 2026-12-03). A unit test in `cli-meta` fails when they do, so a clash is caught in CI instead of one export shadowing the other. The test also covers what later work adds to `cli-utils`, such as the `lean-api` context helpers (`matchFiles`, `fromPathTemplate`).

`npm i -g lumpcode` is the documented install command.

### Package dependencies

| Package | Depends on |
| --- | --- |
| `lumpcode` | `@lumpcode/cli`, `@lumpcode/cli-utils`, `@lumpcode/recipes`, exact versions. `cli-types` and `core` come through them. |
| `@lumpcode/cli` | `@lumpcode/core` only (unchanged). No CLI source imports `cli-utils`, `recipes` or `cli-types` today (checked 2026-12-03), and none may. |

### How the CLI finds the library

`lumpcode`'s `bin` sets `LUMPCODE_LIBRARY_DIR` to its own package folder in the environment of the `@lumpcode/cli` process it spawns (an existing value is kept, so tests and a dev checkout can point it elsewhere). The daemon and every child the CLI starts inherit it. The CLI never resolves `lumpcode` by walking up from its own install.

| CLI started as | `LUMPCODE_LIBRARY_DIR` |
| --- | --- |
| `lumpcode` from `npm i -g lumpcode` | the global `…/node_modules/lumpcode` |
| `npx lumpcode` from `npm i -D lumpcode` | the project's `node_modules/lumpcode` |
| any, with the variable already set (tests, a dev checkout) | kept |
| `@lumpcode/cli`'s own bin | unset: no library fallback, no `.lumpcode/.types/` |

An upgrade usually reinstalls into the same folder, so the transpile cache key also carries the CLI version (step 4). A running daemon keeps the value and the old CLI code until it is restarted.

### Authoring packages

| Specifier | From the project | From the `lumpcode` install | Reported by `lump-plan` |
| --- | --- | --- | --- |
| `lumpcode` | yes, first | yes, when the project has none | yes |
| `@lumpcode/recipes`, `@lumpcode/cli-utils`, `@lumpcode/cli-types`, `@lumpcode/core`, and their subpaths | yes, only | no | yes |
| any other package | unchanged (external, resolved by Node from the project) | no | no |

### Resolution rule, per authoring import in a lump file (or any file it reaches)

1. Resolvable from that file with Node resolution (`createRequire(<file>).resolve(<specifier>)`, which walks up through hoisted `node_modules`): use the project's copy, import unchanged.
2. Otherwise, for `lumpcode` when `LUMPCODE_LIBRARY_DIR` is set: resolve it from that folder (`createRequire(<LUMPCODE_LIBRARY_DIR>/package.json)`) and import it by absolute file URL, still external to the bundle. Its own imports of `@lumpcode/*` resolve from its install, never from the project.
3. Otherwise the import fails:
   - `lumpcode`: `Cannot import lumpcode: install lumpcode (npm i -g lumpcode), or add it to the project.`
   - `@lumpcode/recipes`, `cli-utils`, `cli-types` or `core`, or a subpath of one: `Cannot import <specifier>: import from lumpcode instead, or add <package> to the project.`

A lump may import `lumpcode` from the install and a `@lumpcode/*` package from the project. Both load, at their own versions; the version warning below shows the project copy.

### Visibility

`lump-plan` prints one line per authoring package the lump imports, after the existing summary lines:

```text
authoring: lumpcode 0.12.0 (installed with lumpcode)
authoring: @lumpcode/cli-utils 0.11.0 (project)
```

When a project copy's version differs from the running CLI's version, `lump-plan` and `run` print this warning, and a daemon writes it to its log once per lump per daemon start:

```text
@lumpcode/cli-utils 0.11.0 from the project differs from CLI 0.12.0. Update it, or remove it to use the copy installed with lumpcode.
```

This is a warning only. Exit codes do not change. `lump-plan --json` gains `authoringPackages: { name, source: 'project' | 'lumpcode', version }[]`.

### Other package missing

The import failure message gains one sentence: `Install <package> in the project; only lumpcode comes with the lumpcode install.`

### Editor types

| Path | Committed | Written by | Content |
| --- | --- | --- | --- |
| `.lumpcode/tsconfig.json` | yes | `setup` and `lump-create`, only when the file is missing | `noEmit`, `strict`, `moduleResolution: "Bundler"`, `include: ["**/*.ts"]`, and one `paths` entry: `lumpcode` → `["../node_modules/lumpcode", "./.types/lumpcode"]`. `@lumpcode/*` get no entry: they resolve from the project's `node_modules` like at runtime, so the editor flags the same imports the CLI rejects. `types: ["node"]` only when `@types/node` resolves from the project. |
| `.lumpcode/.types/<pkg>/` | no (gitignored) | `setup`, `lump-create`, `lump-plan`, `run` (not the daemon) | `lumpcode/` with its `package.json` and `.d.ts` files, and the four scoped packages' `package.json` and `.d.ts` files under `lumpcode/node_modules/@lumpcode/<pkg>/`, copied from `LUMPCODE_LIBRARY_DIR`. The nesting lets `lumpcode`'s re-exports resolve while a lump's own `@lumpcode/*` import does not. No JavaScript. Not written when the variable is unset. |
| `.lumpcode/.types/.version` | no | same | the CLI version that wrote the folder. A different version rewrites the whole folder. |

`.lumpcode/.types/` is ignored the same way `.lumpcode/.cache/` is today: `appendMissingGitignoreLines` adds the line to the project's root `.gitignore` when missing, and the `.lumpcode/.gitignore` body written by `scaffoldLumpcodeProject` gains it for new projects. An existing `.lumpcode/tsconfig.json` is never modified.

`.lumpcode/.types/` is written whenever `LUMPCODE_LIBRARY_DIR` is set, whatever the project installs. TypeScript tries `../node_modules/lumpcode` first, so a project that installs `lumpcode` never reads it; writing it anyway keeps one rule and covers a clone before `npm install`. Every listed command checks `.types/.version`, so a fresh clone or an upgrade done outside the CLI is picked up by the next one an operator runs; `run` is listed for operators who use nothing else. The daemon never writes it: workers have no editor, and the daemon does not write to the checkout outside a tick.

### `setup`

The question `Install @lumpcode/cli-utils and @lumpcode/recipes?` and its `npm install` are removed.

## Technical approach

| Step | Files | Change |
| --- | --- | --- |
| 0 | `packages/apps/cli-meta/` | `src/index.ts` with the two `export *`, built to `dist/` with `.d.ts`; `main`, `types`, `exports` and `files` in `package.json`; exact dependencies on `@lumpcode/cli`, `cli-utils`, `recipes`; `bin/lumpcode.js` sets `LUMPCODE_LIBRARY_DIR` when unset; README rewritten. `unit.test.ts` asserts the two packages' export names are disjoint. |
| 1 | `scripts/set-npm-versions.mjs` | Write every internal dependency as an exact version instead of `^`, so `lumpcode` always pulls matching packages. `@lumpcode/cli/package.json` is unchanged. |
| 2 | new util `packages/apps/cli/src/utils/resolveAuthoringPackage/` | `resolveAuthoringPackage({ specifier, importerPath }) → Success<{ name, source: 'project' \| 'lumpcode', version, resolvedPath }> \| Failure<string>`, plus the `AUTHORING_PACKAGES` list. **Single owner** of the authoring list, the project-first rule, the rule that only `lumpcode` falls back to `LUMPCODE_LIBRARY_DIR`, the two failure messages and reading the resolved version. No other module decides which copy is used. |
| 3 | `utils/transpileTypeScriptToCachedMjs/main.ts` | Always bundle with `packages: 'external'` (the output is unchanged for non-bundled entries). An esbuild `onResolve` plugin for authoring specifiers calls `resolveAuthoringPackage`, returns the library copy's absolute path as external when the source is `lumpcode`, keeps the bare specifier for a project copy, and fails the transpile with its message when there is no copy. The transpile returns the list of `AuthoringPackageSource` it used. |
| 4 | same file | The cache key adds the CLI version, `LUMPCODE_LIBRARY_DIR` and, per authoring import, its source and resolved path, so an upgrade or a Node switch invalidates the cache. |
| 5 | `utils/resolveImportable/main.ts` and the import failure path | Append the "only lumpcode comes with the lumpcode install" sentence to `ERR_MODULE_NOT_FOUND` for another package. |
| 6 | new util `packages/apps/cli/src/utils/writeAuthoringTypes/` | `writeAuthoringTypes({ projectRoot }) → Success<void> \| Failure<string>`: owns `.lumpcode/.types/` (layout above) and its `.version` check, and the gitignore line. `ensureLumpcodeTsconfig({ projectRoot })` in the same util owns writing `.lumpcode/tsconfig.json` when missing. |
| 7 | `commands/lump-plan`, `commands/run`, daemon tick logging | Print the `authoring:` lines and the version warning from the transpile result. `lump-plan --json` field. Daemon: once per lump per start. |
| 8 | `commands/setup/main.ts`, `commands/lump-create/main.ts` | Remove `maybeInstallAuthoringPackages` and `AUTHORING_PACKAGES_INSTALL`. Call `ensureLumpcodeTsconfig` and `writeAuthoringTypes`. The TypeScript stubs both commands write import from `lumpcode` instead of `@lumpcode/cli-utils`. |
| 9 | `packages/apps/cli/src/types` feeding `cli-types` | `ResolvedProjectLocalConfig` becomes a plain TypeScript type instead of `z.infer<…>`, so `cli-types/dist/index.d.ts` has no `zod` import. The CLI keeps its schema and checks the two stay equal with a type-level test. |

## Testing strategy

| Level | Test | Covers |
| --- | --- | --- |
| Unit | `resolveAuthoringPackage/unit.test.ts` | Project copy wins; `LUMPCODE_LIBRARY_DIR` fallback for `lumpcode` only; one of the four scoped packages with no project copy fails with the import-from-lumpcode message even when the variable is set; variable unset gives the install message; subpaths from the project; version read; other specifiers, `@lumpcode/cli` and `@lumpcode/dashboard` included, rejected |
| Unit | `cli-meta/unit.test.ts` | `cli-utils` and `recipes` export names are disjoint; the entry exposes `defineConfig` and `retryUntilGreen`; `bin` sets `LUMPCODE_LIBRARY_DIR` and keeps an existing value |
| Unit | `@lumpcode/cli` package check | `dependencies` has no `@lumpcode/*` other than `core`; no source file imports `cli-utils`, `recipes` or `cli-types` |
| Unit | `writeAuthoringTypes/unit.test.ts` | Folder written, rewritten on version change, untouched on same version, written even when the project installs `lumpcode`; tsconfig written only when missing |
| Unit | `run` tests | `run` rewrites a stale `.lumpcode/.types/` |
| Integration | `transpileTypeScriptToCachedMjs` tests with fixtures under `os.tmpdir()` | No `node_modules`: a `lumpcode` import runs from `LUMPCODE_LIBRARY_DIR`, a `@lumpcode/recipes` import fails. With a project copy: that copy is used. Cache invalidates when the CLI version or `LUMPCODE_LIBRARY_DIR` changes. |
| Integration | `lump-plan` tests | `authoring:` lines, mismatch warning, `--json` field |
| Unit | `setup` tests (`jsTsStubs.unit.test.ts`, `general.unit.test.ts`) | The install question is gone; tsconfig and `.types` are written. Existing assertions about the install prompt are removed. |
| Type | cli-types build check | `dist/index.d.ts` contains no `from 'zod'` |
| E2E | new scenario | A fixture repo with no `package.json` runs a lump that imports `retryUntilGreen` from `lumpcode`, and rejects one that imports `@lumpcode/recipes` with the import-from-lumpcode message, through the `lumpcode` bin |

## Docs updates

| Document | Change |
| --- | --- |
| Every install command (`DOCS`, READMEs, website, install prompt, skill) | `npm i -g lumpcode`. Every import in docs, scaffolds, templates and the skill comes from `lumpcode`. A short packages reference page lists the scoped packages as building blocks. |
| `DOCS/start/first-pr.md`, `DOCS/start/worker.md` | Remove "add `@lumpcode/cli-utils` and `@lumpcode/recipes` to `package.json`" and the worker `npm install` warning for TypeScript lumps |
| `DOCS/author/recipes.md` | "Comes with `lumpcode`. Install `lumpcode` in the project only to pin a version." |
| `DOCS/reference/troubleshooting.md` | The version mismatch warning, the "import from lumpcode instead" message and the "only lumpcode comes with the lumpcode install" message |
| `packages/apps/website/app/assets/install-prompt.md` | Remove the authoring packages install step |
| `.agents/memory/domain/distribution.md` | Replace the "recipe configs need the packages under the project" line |

## Acceptance criteria

1. In a repo with no `package.json` and no root `tsconfig.json`, a lump importing `retryUntilGreen` from `lumpcode` passes `lump-plan` and runs, with only `npm i -g lumpcode`.
2. With `@lumpcode/recipes` installed in the project at another version, the lump uses it, `lump-plan` shows `(project)` and the warning, and the exit code is unchanged.
3. After `lumpcode` is upgraded, the next `lump-plan` recompiles the lump and rewrites `.lumpcode/.types/`.
4. In that repo, opening `.lumpcode/lumps/<name>/config.ts` in VS Code shows no unresolved `lumpcode` import.
5. `setup` never prompts to install a package and never runs a package manager.
6. The published `cli-types` typings do not import `zod`.
7. With only `npm i -g lumpcode`, `import { defineConfig, retryUntilGreen } from 'lumpcode'` runs and type-checks in that repo.
8. `lumpcode`, `@lumpcode/cli`, `cli-utils` and `recipes` of one release depend on each other at that exact version, and `@lumpcode/cli` depends on no `@lumpcode/*` package other than `core`.
9. Only `resolveAuthoringPackage` decides which copy an import uses; `lump-plan`, `run` and the daemon only read its result.
10. In that repo, a lump importing `@lumpcode/recipes` fails `lump-plan` with `Cannot import @lumpcode/recipes: import from lumpcode instead, or add @lumpcode/recipes to the project.`
