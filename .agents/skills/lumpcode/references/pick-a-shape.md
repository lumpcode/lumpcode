# Pick a lump shape

Copy one folder from this skill’s `assets/lumps/` into `.lumpcode/lumps/<lumpName>/`, then change `command`, paths, and the prompts. Run `lumpcode lump-plan <lumpName> --contexts` before `run`.

Every asset is a `config.ts` with a `workflow`: one async function per context that prompts the agent, runs commands, and returns what happens to the branch. Loops and conditions are plain TypeScript. Write a new lump as a workflow ([workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md)).

| If you need… | Copy | Why |
|--------------|------|-----|
| Path-pattern contexts (`{NAME}` captures, optional `$upperFirst` / `$kebab` / …) and one prompt | `assets/lumps/context-list-json/` | `contextListJson` matching, `agent.prompt`, `{ push: false }` when the agent fails |
| Agent work that must pass a command (`npm test`, build, …) | `assets/lumps/retry-until-green/` | `retryUntilGreen` from `@lumpcode/recipes` |
| Work that branches (implement → verify → fix or hold back → review by a second agent) | `assets/lumps/branching-workflow/` | A hand-written fix loop with `shell`, `if`s on the result, and `agent.session('claude-code')` |
| A scan with skip logic **and** retries (e.g. untested modules) | `assets/lumps/coverage-sweep/` | Inline `contextMatchFn` + `retryUntilGreen`, held back while red |

Install authoring packages in the **user’s** repo (not only this skill):

```bash
npm install --save-dev @lumpcode/cli-utils @lumpcode/recipes
```

Every asset needs `@lumpcode/cli-utils`; `retry-until-green` and `coverage-sweep` also need `@lumpcode/recipes`.

An existing lump with `prompt` or `steps` (deprecated, removed in 0.12) is documented in [steps.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/steps.md). Prefer converting it to one of these workflow shapes: `branching-workflow` covers what a `StepFn` graph did.

Staged folder backlogs (`todo/` → `completed/`, requirements, TDD stages) are **`@lumpcode/recipes`** (`backlog`, `featureBacklog`), not these templates. Walk through `backlog` in [backlog.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/backlog.md). Recipe field list: [recipes README](https://github.com/lumpcode/lumpcode/blob/main/packages/recipes/README.md).

More shapes (migration, codemod, docs gen, cross-lump `dependsOnContexts`): [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md).
