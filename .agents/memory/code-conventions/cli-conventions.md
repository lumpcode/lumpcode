# CLI conventions

Command shape, flags, and what the CLI may touch on disk.

- `setup` is the interactive first-run drive (website/docs newcomer path; do not teach `project-setup` as how you create a project); no-op when `.lumpcode/local.json` is valid and a lump already exists (resume only fills `local.json` / first-lump holes); `project-setup` remains flag-only. TypeScript first-lump stub defaults to `*.ts` (not `*.js`) so `node_modules` or build JS files are not scanned as contexts. Skill install (`npx skills add lumpcode/skills`) must be non-interactive (no TTY hangs); tests mock it
- Unregistered `login`/`logout` command modules are **implementation-only** — do not document in user-facing README/DOCS (`npm login` in `DOCS/publishing.md` is npm registry auth only). The worker's internal processes (supervisor, orchestrator, executor, branch discovery) run through `LUMPCODE_INTERNAL_ENTRY` (`utils/internalEntry`) and are never commands; `stop` stops the whole worker
- Arguments before options in usage; long option names in camelCase (e.g. `--lumpName`, `--contextName`, `--lines`) to match Commander/schema — avoid single-char keys needing special `addCommand` handling
- Lump-config `agent.command`: registered tag (`"claude-code"`, `"grok"`, …) **or** an imported `AgentCommandModule` (`import * as myAgent from './agents/my-agent.ts'`); never a path string or shell flags — agent flags belong in the module's `command` (`executable` + `args`) or `agent.extraArgs`
- Lump configs: omit CLI-default fields (`numberOfContextsPerBranch: 1`, `verbose`/`keepHistory` off); keep only intentional overrides
- Omit boolean flags for defaults; pass once for the non-default — no `--<name> true|false` or legacy two-token boolean argv
- `~/.lumpcode` is reserved for Lumpcode CLI globals (`workers/<project>/`, presets, locks, `auth.json`); do not store unrelated deploy-script secrets, VM config, or SSH keys there
- The CLI is not coupled to GitHub, GitLab, Bitbucket, or Azure DevOps: it stops at `git push`, and opening PRs stays a recipe kit helper (`openPrPostTeardown`), never a CLI feature
