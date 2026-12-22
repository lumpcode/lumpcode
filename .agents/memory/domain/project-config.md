# Project and local config

Project root, `.lumpcode/project.json`, and per-machine `.lumpcode/local.json`. Schemas: `packages/apps/cli/src/schemas/{projectConfig,localConfig}.schema.json`.

### Project root & `project.json`
- **Project root**: directory with `.lumpcode/` and a git checkout (`validateCurrentLumpProjectRoot` checks `.lumpcode/` and `git rev-parse --git-dir` so linked worktrees with a `.git` file pass). Engine `projectRoot` is the parent of `.lumpcode/`.
- **`project.json`** (committed): `projectName` (`[a-zA-Z0-9_-]+`, names `~/.lumpcode/workers/<project>/`), plus optional team defaults (`primaryBranch`/`primaryBranches`, `command`, `maximumNumberOfConcurrentBranches`, `keepHistory`, `writeTranscripts`, `envFiles`, `refreshCommand`).
- **Worker read source**: workers read `project.json` via `git show origin/<primary>:.lumpcode/project.json` (`readCommittedProjectJson`), never from main-worktree disk.

### Scaffolded files
- `scaffoldLumpcodeProject` (`packages/apps/cli/src/utils/scaffoldLumpcodeProject/main.ts`) creates `.lumpcode/.gitignore` (`LUMPCODE_GITIGNORE_BODY`) and `.lumpcode/groups/global.json` (`discoveryBranch: primaryBranch`, `cron: '*/5 * * * *'`).
- `setup` / `project-setup` never edit the root `.gitignore`; `setup` commits `.lumpcode/.gitignore` and `.lumpcode/groups/` (`COMMIT_ALLOWLIST`). `run` and `start` do not scaffold them.

### `local.json` (gitignored)
- **Required for `run` / `start`**: `mode` (`'shared' | 'dedicated'`); merged config requires `primaryBranch`, `primaryBranches`, or deprecated `projectBaseBranch` (warns once via `resolvePrimaryBranches`). `workspaceStrategy` is ignored with one warning. No `--mode`/`--force` CLI flags — edit `local.json`.
- **Worker/machine overrides**: `disabled` (pauses scheduled worker runs only; `run` unaffected), `maxParallelRun` (int ≥ 1, default `1`, counts worker `LumpExecution`s only; `start --maxParallelRun` overrides), `maxDiscoveryWorktrees` (default `maxParallelRun`, min `1`), `verbose`, `envFiles`, `refreshCommand`, `logRetention.maxAgeDays` (int ≥ 0, default `14`, `0` = keep; swept on `run` and hourly by supervisor).
- **Reloading**: the orchestrator reads config once at startup; run `lumpcode restart` after editing `local.json` or pushing `project.json` changes. When integrating on `dev`, set `primaryBranch` / `primaryBranches` to `dev`.
