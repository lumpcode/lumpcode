# lumpcode

The one package for Lumpcode: the `lumpcode` command and the whole authoring library.

```bash
npm i -g lumpcode
```

A lump imports everything from `lumpcode`:

```ts
import { defineConfig, retryUntilGreen } from 'lumpcode';
```

With only the global install, that import runs in any repo, with no `package.json` or `node_modules`. `lumpcode setup` and `lumpcode lump-create` write `.lumpcode/tsconfig.json`, and the CLI keeps `.lumpcode/.types/` up to date, so editors type-check lumps too.

To pin a version for a project, install it there: `npm i -D lumpcode`. The project's copy then wins, and the CLI and the library always match. `lumpcode lump-plan <lump>` shows which copy each import uses.

Documentation: [lumpcode.com/docs](https://www.lumpcode.com/docs).

## Building blocks

`lumpcode` re-exports these packages at one exact version. They stay published; importing one of them needs it installed in the project.

| Package | Role |
| ------- | ---- |
| [`@lumpcode/cli`](https://www.npmjs.com/package/@lumpcode/cli) | The `lumpcode` command (runtime) |
| [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils) | `define*` helpers and lump config types |
| [`@lumpcode/recipes`](https://www.npmjs.com/package/@lumpcode/recipes) | Recipes (`featureBacklog`, …) and the kit (`retryUntilGreen`, …) |
| [`@lumpcode/cli-types`](https://www.npmjs.com/package/@lumpcode/cli-types) | Lump config types |
| [`@lumpcode/core`](https://www.npmjs.com/package/@lumpcode/core) | Engine API (`runLump`) |
