# Memo: stable native binaries (Bun 1.5 AOT study)

Quick feasibility study written on 2026-12-21, after Bun 1.5 introduced AOT compilation (`bun compile`). Promoted from `IDEAS.yaml` (`stable-native-binaries`) into `keep/`. Not a contract: `requirements.md` still has to be grilled if and when this item is unparked.

## Current decision (2026-12-21)

Stay on Node 22+ and `npm i -g lumpcode` for now. Revisit only when real users without Node ask for a standalone install (non-JS repos, minimal Docker or VM images, Homebrew or `curl`).

Why not now:
- Lumpcode orchestrates multi-minute coding-agent turns and git commands, so faster CLI startup and lower memory do not move the needle for users.
- Coding-agent CLIs already live in developer environments where Node is trivial to have, and running user lumps on Node avoids "works in Node, breaks in Bun" issues for arbitrary project npm dependencies.
- The real cost is release ops (Apple Developer ID notarization, Windows Authenticode signing, 5 to 6 platform CI builds, Homebrew and curl channels), not the compiler.
- `drop-sea-binaries` (completed 2026-12-08) removed the previous Node SEA build specifically to drop the dual-runtime maintenance tax. Do not re-introduce a second runtime path.

## Why Bun 1.5 is the leading option when unparked

Bun 1.5 `bun compile --aot-allow-code-from-disk` solves the main technical problems that made Node SEA painful:
- **Runtime `.ts` and `.js` loading works.** By default, `bun compile` (AOT) strips the JIT and rejects dynamic `import()` of files outside the binary (`MODULE_NOT_FOUND`). Passing `--aot-allow-code-from-disk` keeps Bun's transpiler and bytecode interpreter inside the executable so user lump configs, templates, and custom commands load from disk at runtime (interpreted speed is fine for config and orchestration glue).
- **No `esbuild` sidecar.** Bun's built-in transpiler and `Bun.build` (which supports plugins) can replace both `@vercel/ncc` and externalized `esbuild` in `@lumpcode/cli`.
- **No `--trim` for Lumpcode.** `bun compile --trim` strips unused runtime APIs down to ~20 to 25 MB, but calling a stripped API throws `ERR_FEATURE_REMOVED` or `ERR_MODULE_NOT_FOUND`. Because user lumps can import arbitrary Node APIs that Lumpcode itself never uses, the binary must stay untrimmed (~70 MB AOT base on Linux x64, plus what `--aot-allow-code-from-disk` retains for the transpiler and built-in sources).
- **Small Node API footprint in Lumpcode itself.** Across `core`, `cli`, `recipes`, and `dashboard`, Lumpcode uses only 12 standard `node:*` modules (`child_process`, `crypto`, `fs`, `fs/promises`, `http`, `module`, `os`, `path`, `process`, `readline/promises`, `url`, `util`) and zero native C++ addons.

## Codebase touchpoints

1. **TS loader and authoring imports** (`packages/apps/cli/src/utils/transpileTypeScriptToCachedMjs/main.ts`, `packages/apps/cli/src/utils/resolveImportable/main.ts`, `packages/apps/cli/src/utils/resolveAuthoringPackage/main.ts`, `packages/apps/cli/src/utils/writeAuthoringTypes/main.ts`):
   - Replace `esbuild` and the `ncc` `new Function('p', 'return import(p)')` workaround with `Bun.build` or native `.ts` loading.
   - A standalone binary has no `LUMPCODE_LIBRARY_DIR` folder on disk. Embed the `lumpcode` authoring bundle and `.d.ts` files inside the binary (`$bunfs`) and extract them to a versioned cache dir (for runtime `'lumpcode'` imports when not installed in the project, and for `.lumpcode/.types/` editor types).
   - Verify `node:module` `createRequire(fromPath).resolve()` against project `node_modules` from inside a compiled binary.
2. **Self-spawning worker processes** (`packages/apps/cli/src/utils/internalEntry/main.ts`):
   - `spawnInternalEntry` currently spawns `process.execPath` with `[process.argv[1]]`. In a compiled binary, `process.execPath` is `lumpcode` itself, so spawn `process.execPath` with `[]` and `LUMPCODE_INTERNAL_ENTRY`.
3. **Run-abort watchdog** (`packages/apps/cli/src/utils/installRunAbortHandlers/main.ts`, `packages/apps/cli/src/utils/installRunAbortHandlers/watchdogSource.ts`):
   - Currently spawns `node -e <source>`, which fails silently without Node. Move it into `internalEntry` as a fifth internal entry spawned via `process.execPath`.
4. **Bundled assets** (`packages/apps/cli/scripts/build.js`, `packages/apps/cli/src/utils/resolveBundledAssetPath/main.ts`):
   - `__dirname` and `import.meta.dir` point to virtual `$bunfs/...` in a compiled binary. Embed JSON schemas and preset command `.js` files as static assets and extract presets to `~/.lumpcode/commands/` from `$bunfs`.
5. **Process, signal, and Windows spawn semantics** (`packages/core/src/helpers/execBinary/main.ts`, `packages/core/src/utils/killProcessTree/main.ts`, `packages/core/src/utils/resolveSpawnExecutable/main.ts`):
   - Verify detached process groups (`process.kill(-pid)`), inherited log fds, `SIGINT`/`SIGTERM` forwarding, and Windows `.cmd` shim spawning under Bun's `node:child_process`.

## Distribution direction (single runtime, not two)

When unparked, replace the Node CLI bundle with one compiled Bun binary everywhere instead of maintaining both:
- Publish GitHub Release binaries (signed and notarized on macOS, Authenticode signed on Windows), a Homebrew tap, and a curl/PowerShell installer.
- Keep `npm i -g lumpcode` working via platform-specific `optionalDependencies` (`@lumpcode/cli-darwin-arm64`, etc.), launching the same compiled binary.
- Keep `@lumpcode/core`, `@lumpcode/cli-utils`, `@lumpcode/recipes`, and `lumpcode`'s library exports 100% Node-compatible (no `Bun.*` APIs in libraries) so projects can keep using `npm i -D lumpcode`.
- Monorepo tooling (`npm`, `vitest`, `tsc`) stays an independent choice; `bun compile` can be used only in the CLI build step.

## Recommended first step when unparked

Before investing in signing certificates or release channels, run a half-day spike on a branch:
1. Run `test:e2e:fast` and `test:e2e:worker` against `bun dist/index.js` on Linux, macOS, and Windows to verify `node:child_process`, signals, and worker lifecycle.
2. Compile `packages/apps/cli/src/root.ts` with `bun compile --aot-allow-code-from-disk`, measure real binary size per OS, and verify loading a real `.lumpcode/lumps/*/config.ts` that imports `'lumpcode'` without a local `node_modules`.

## Open questions for the grill

1. What user signal unparks this (non-JS teams, container/VM image size, Homebrew requests)?
2. Are macOS Apple Developer notarization and Windows Authenticode certificates already in place, or budgeted?
3. How does `Bun.build` / `--aot-allow-code-from-disk` handle user lumps that import CJS/ESM third-party npm packages from a project's `node_modules`, and what is the exact binary size on Linux, macOS, and Windows?
4. Should `~/.lumpcode/runtime/<version>/` hold the extracted authoring package and presets, and how are stale versions cleaned up?
