# remove-windows-specifics

Decided 2026-12-15, while fixing the Windows E2E of `orchestration-rearch/independent-run` (PR #523): native Windows is a non-goal of the worker re-architecture, so `windows-latest` left the CI matrix (`.github/workflows/build-cli.yml`) and the 0.12.0 docs say to use WSL 2. This item removes what stays behind. How to really support Windows (Task Scheduler, Job Objects, `cmd.exe` quoting) is an open question for later, with `keep/windows-step-job-object`.

## Where the Windows code is (checked 2026-12-15)

Non-test files with `win32` branches:

- core: `helpers/execAsync`, `helpers/execBinary`, `utils/killProcessGroup`, `utils/killProcessTree`, `utils/resolveSpawnExecutable`, `utils/shellSingleQuote`.
- CLI: `commands/setup`, `utils/atDirectory` (`cd /d`), `utils/installRunAbortHandlers/watchdogSource.ts`, `utils/killDaemonLeftovers`, `utils/killExecutionLeftovers`, `utils/launchStartDaemon/runForeground.ts`, `utils/makeLumpWorkspaceFns`, `utils/runRefreshCommand` (`cmd.exe /d /s /c`), `utils/shellBestEffort`, `utils/writeJsonFile`.
- E2E harness: `createE2ePathAgent.ts`, `daemonHelpers.ts`, `runCli.ts`, `subprocessEnv.ts`.
- About 22 test files skip or branch on `win32` (for example EXEC-S2, RUN-S11).

## Known Windows bug left in place

`runRefreshCommand` spawns `cmd.exe /d /s /c <command>` through `execBinary`, which lets Node quote the argument C-style (`\"`); `cmd.exe` does not understand that, so any `refreshCommand` with double quotes fails on Windows (output ignored, only "exit 1"). The fix, if Windows comes back, is Node's own `shell: true` form: `windowsVerbatimArguments` with `/d /s /c "<command>"`.

## Before removing

- Check with the docs that nothing public still promises native Windows (`DOCS/`, website, README).
- Keep anything WSL needs: WSL is Linux, so nothing `win32`-specific should be needed there.
