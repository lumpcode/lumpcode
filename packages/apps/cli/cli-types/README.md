# @lumpcode/cli-types

TypeScript types and small `defineX` identity helpers for authoring **Lumpcode** lump configuration (`config.ts` / `config.js`) and command modules (`.lumpcode/commands/<name>.ts` or `.js`). Runtime is just identity functions; the value is purely the type hints.

> Most lumps do not need this package: install [`lumpcode`](https://www.npmjs.com/package/lumpcode) (`npm i -g lumpcode`, Node 22+) and import the same types and helpers from `'lumpcode'`, with no project install.

## Install

Importing `@lumpcode/cli-types` directly needs it installed in the project:

```bash
npm install --save-dev @lumpcode/cli-types
```

> Prefer [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils) (or `lumpcode`, which re-exports it) for new authoring work (same `define*` helpers plus runtime utils and preset option types). This package stays soft-aligned: `defineConfig` / hook helpers accept the same generics.

## Usage

`config.ts` (or `config.js`):

```ts
import { defineConfig } from '@lumpcode/cli-types';

export default defineConfig({
  baseBranch: 'main',
  agent: { command: 'copilot' },
  contexts: [{ name: 'utils', variables: { FILE: 'src/utils.ts' } }],
  async workflow({ context, agent }) {
    await agent.prompt(`Fix @${context.variables.FILE}`);
  },
});
```

`defineConfig` infers `V` from `lumpVariables` and the context variables from `contexts`, so `workflow` sees both typed. Explicit `<V, RV, CV>` still works: `RV` types the workflow result's `variables`; all default to `LumpVariables` / `JsonObject`.

Command module (`.lumpcode/commands/my-agent.ts` or `.js`):

```ts
import { defineCommand } from '@lumpcode/cli-types';

type Options = { approval?: 'ask' | 'never' };

export const command = defineCommand<Options>(({ prompt, sessionId, options }) => ({
  executable: 'my-agent',
  args: ['--chat', sessionId, ...(options.approval ? ['--approval', options.approval] : []), '--message', prompt],
}));

// Optional: creates a session and returns its id (a UUID when absent).
export const createSession = async () => crypto.randomUUID();
```

Lumpcode transpiles project **`.ts`** config, hooks, and command modules at load time. Shipped presets under `~/.lumpcode/commands/presets/` remain **`.js` only**.

## What's exported

- **Config helpers** — `defineConfig`, hook `define*` helpers for lump `config.ts` / `config.js`.
- **Command-module helpers** — `defineCommandModule<Options>` (an `AgentCommandModule`), `defineCommand<Options>` (its `command`).
- **Types** — lump config and command-module shapes, plus engine types re-exported from [@lumpcode/core](https://www.npmjs.com/package/@lumpcode/core).

Full list: [Types](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md).

## Docs

Field reference and hook signatures live in the CLI docs: [Lump config](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md) and [Types](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md). New configs should prefer [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils), which includes everything here.

## Related packages

| Package | npm | Role |
| ------- | --- | ---- |
| `@lumpcode/cli` | [npm](https://www.npmjs.com/package/@lumpcode/cli) | CLI: project setup, run, worker, status |
| `@lumpcode/core` | [npm](https://www.npmjs.com/package/@lumpcode/core) | Engine API (`runLump`) |
| `lumpcode` | [npm](https://www.npmjs.com/package/lumpcode) | Unscoped npm alias for `@lumpcode/cli` |
