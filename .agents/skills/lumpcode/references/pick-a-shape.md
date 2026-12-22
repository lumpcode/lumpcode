# Pick a lump shape

Copy a folder from `assets/lumps/` into `.lumpcode/lumps/<lumpName>/`, adjust `agent`, paths, and prompts, then validate with `lumpcode lump-plan <lumpName> --contexts`.

| If you need… | Copy | Why |
|--------------|------|-----|
| Path-pattern contexts (`{NAME}` + `$upperFirst` / `$kebabCase` / …) and one prompt | `assets/lumps/path-template/` | `fromPathTemplate`, `agent.prompt`, `{ push: false }` on failure |
| Agent work checked by a command (`npm test`, build, …) | `assets/lumps/retry-until-green/` | `retryUntilGreen` from `lumpcode` |
| Branching workflow (implement → verify → fix/hold back → second-agent review) | `assets/lumps/branching-workflow/` | Hand-written `shell` fix loop + `agent.session('claude-code')` |
| Repo scan with skip logic **and** retries (e.g. untested files) | `assets/lumps/coverage-sweep/` | `matchFiles` + `retryUntilGreen`, held back while red |

- Legacy `prompt`/`steps` lumps (removed in 0.12) convert via [migrate-0-12.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/migrate-0-12.md); `branching-workflow/` covers multi-step flows.
- Staged ticket backlogs (`todo/` → `completed/`, TDD stages) belong on recipes (`backlog`, `featureBacklog`): [backlog.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/backlog.md) · [recipes README](https://github.com/lumpcode/lumpcode/blob/main/packages/recipes/README.md).
- More patterns (migrations, issue queues, cross-lump `dependsOnContexts`): [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md).
