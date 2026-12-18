import path from 'node:path';

import type { ContextsFn, JsonObject, LumpVariables } from '@lumpcode/cli-utils';

import { ephemeralContextListFn, listTodoRelativeDirs } from '../../kit';

export function assertProjectRelativeBacklogItemsDir(backlogItemsDir: string): void {
    if (path.isAbsolute(backlogItemsDir)) {
        throw new Error(`backlogItemsDir must be project-root-relative, not absolute: ${backlogItemsDir}`);
    }
}

export function abstractionFinderContextList<V extends LumpVariables = LumpVariables>(input: {
    projectRoot: string;
    backlogItemsDir: string;
    maxPendingAbstractions: number;
}): ContextsFn<JsonObject, V> {
    const todoDir = path.join(input.projectRoot, input.backlogItemsDir, 'todo');
    return ephemeralContextListFn<V>({
        async contextCount() {
            const pending = (await listTodoRelativeDirs(todoDir)).length;
            return pending >= input.maxPendingAbstractions ? 0 : 1;
        },
        variables: {
            BACKLOG_ITEMS_DIR: input.backlogItemsDir,
        },
    });
}

export function buildFinderPrompt({
    backlogItemsDir,
    scanDirectories,
    utilDir,
    customPrompt,
}: {
    backlogItemsDir: string;
    scanDirectories?: string[];
    utilDir?: string;
    customPrompt?(): string;
}): string {
    if (customPrompt) {
        return customPrompt();
    }

    const scanLabel = scanDirectories && scanDirectories.length > 0
        ? scanDirectories.map((dir) => `@${dir}`).join(' and ')
        : 'the codebase';
    const materializeDir = utilDir ?? scanDirectories?.[0];
    const materializeLine = materializeDir
        ? `- Would materialize as a new util under @${materializeDir}/<utilName>/, following existing conventions there.`
        : '- Would materialize as a new util in the scanned tree, following existing conventions there.';
    const refactorScope = scanDirectories && scanDirectories.length > 0
        ? scanDirectories.join(' and ')
        : 'the scanned tree';

    return `
Scan ${scanLabel} for duplicated logic that appears in multiple places (same pattern, not merely similar file structure).

List existing backlog item names under @${backlogItemsDir}/todo/ and @${backlogItemsDir}/completed/. Do not propose abstractions whose util name already appears in either directory.

Pick exactly one new abstraction that:
- Has a clear util name matching ^[a-zA-Z0-9_-]+$ that describes the pattern it captures.
${materializeLine}
- Would shrink the codebase: refactoring all call sites in ${refactorScope} should reduce net line count (excluding new unit tests).

Create exactly one new backlog item folder at @${backlogItemsDir}/todo/<utilName>/ with:
- desc.yml containing:
  - name: <utilName> (must match folder name)
  - task: a concise summary of the repeated pattern, proposed util name, and affected areas
  - priority: max existing priority in todo/ plus 1 (or 1 if todo/ is empty)
  - dependsOn: optional list of util names from todo/ or completed/ that must land first (only when clearly needed)
- requirements.md: an implementation-ready requirements document for the same util name. It should be self-contained and include:
  - Problem statement and repeated pattern
  - Goals and non-goals
  - Proposed util API and affected files
  - Acceptance criteria (including net line reduction and unit tests)

Do not implement code. Only create @${backlogItemsDir}/todo/<utilName>/desc.yml and @${backlogItemsDir}/todo/<utilName>/requirements.md.

Do not take too much time looking for every possible abstraction. Once you found a good abstraction, stop and create the backlog item.
    `.trim();
}
