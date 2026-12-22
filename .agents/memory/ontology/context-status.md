# Context status and marker commit

Each context is `toDo`, `branchPushed`, or `finished` (`ContextStatus` in `packages/core/src/types/ContextStatus.ts`), derived solely from marker commits on the git remote. `.lumpcode/lumps/<lumpName>/contextStatusRecord.json` is only a local cache (`ContextStatusRecord`).

- **Marker format**: CLI writes `LUMP: <lumpName> - <contextName>` (`getGitCommitMessage`); core's bare default is `LUMP:${context.name}`. `finished` means a commit whose full message matches the marker (`commitMessageIncludesMarker`) is an ancestor of `origin/<baseBranch>`. Operators must keep `LUMP` marker lines when squashing.
- **Workflow effect**: `push` not false → marker committed and pushed (`branchPushed`); `push: false`, throw, or abort → stays `toDo`.
- **Manual override**: `context-status --setToFinished` (`packages/apps/cli/src/utils/setContextToFinishedStatus/main.ts`) creates and pushes an empty marker commit directly onto `origin/<baseBranch>` without touching local branches, `HEAD`, or the working tree.
