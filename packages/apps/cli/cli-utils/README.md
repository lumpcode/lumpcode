# @lumpcode/cli-utils

Types, `defineConfig` and other `define*` helpers, and small runtime utilities for writing [Lumpcode](https://www.npmjs.com/package/lumpcode) lumps in TypeScript. It carries the workflow types (`WorkflowFn`, `WorkflowInput`, `WorkflowResult`, `Agent`, `AgentSession`, `Shell`, `ShellResult`, …).

It includes everything in [`@lumpcode/cli-types`](https://www.npmjs.com/package/@lumpcode/cli-types); prefer this package for new configs.

## Install

This package comes with `lumpcode`, which re-exports it. Install that and import from `'lumpcode'`; a lump then runs in any repo, worker clones included, with no `package.json`:

```bash
npm i -g lumpcode
```

Importing `@lumpcode/cli-utils` directly needs it installed in the project. See [Packages](https://www.lumpcode.com/docs/reference/packages).

Docs: [Write a lump](https://www.lumpcode.com/docs/author/write-a-lump) · [Write a workflow](https://www.lumpcode.com/docs/author/workflows) · [Types](https://www.lumpcode.com/docs/config/types) · [Examples](https://www.lumpcode.com/docs/examples/overview).

## Usage

```ts
import { defineConfig, type CursorPresetLumpVariables } from 'lumpcode';

export default defineConfig<CursorPresetLumpVariables & { strict: boolean }>({
  baseBranch: 'main',
  command: 'cursor',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  lumpVariables: { strict: true },
  async workflow({ context, agent, shell, lumpVariables }) {
    await agent.prompt(`Tighten the types in @${context.variables.FILE}.`);
    if (!lumpVariables.strict) return;
    const types = await shell('npx tsc --noEmit');
    return types.succeeded ? { message: 'Types green.' } : { push: false, message: 'tsc still red.' };
  },
});
```

`defineConfig` (and the other variable-carrying `define*` helpers) take independent generics `<V, SV>` for lump and step variable bags. Preset option contracts (`CursorPreset*`, `CopilotPreset*`, `ClaudeCodePreset*`, `OpenCodePreset*`, `CodexPreset*`, `PresetSessionStepVariables`, …) are closed TypeScript types — intersect with your own keys via `& Extra`.

## Build

From the monorepo root:

```bash
npm run build -w=@lumpcode/core
npm run build -w=@lumpcode/cli-types
npm run build -w=@lumpcode/cli-utils
```

## Runtime exports

- `getContextStatus` — remote marker-commit status for a context (locked one-shot fetch)
- `getContextStatuses` — batch status map (one locked fetch, then local reads)
- `makeGitCommitMessageFnFromLumpName` — default `LUMP:<lump> - <context>` messages
- `getGitCommitMessage`, `getLumpCommitPrefixForLump` — commit message helpers
- `readYamlList` — read a YAML file as a flat list (`[]` when missing or not an array)
- `normalizeSteps` — normalize lump `steps` to an array (steps are deprecated, removed in 0.12)
