# Command (agent)

What an agent call (`agent.prompt()` / `agent.session()`) executes.

- **`agent.command`**: a registered tag (`claude-code`, `grok`, `copilot`, `opencode`, `codex`, `antigravity`, `deepseek-harness`, or `.lumpcode/commands/<name>`) or an imported `AgentCommandModule` (`packages/apps/cli/src/types/AgentCommandModule.ts`) — never a path string or shell command line.
- **Exports**: required `command` (returns `{ executable, args, env? }` or nullish to skip); optional `createSession`, `sessionExists`, `deleteSession`, `presentOutput` (`setup`/`teardown` exports are rejected).
- **Shipped presets**: `packages/apps/cli/src/presets/commands/`. Behavior & loading rules: `domain/commands-and-presets.md`.
