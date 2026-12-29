import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { abstractionFinder, mustSucceed } from 'lumpcode';

import { defineLump } from '../../templates/main';

const scanDirectories = ['packages/apps/cli'];
const backlogItemsDir = '.lumpcode/lumps/abstractionImplementer/backlogItems';

async function listTodoFolders(workspacePath: string): Promise<string[]> {
    try {
        const entries = await readdir(path.join(workspacePath, backlogItemsDir, 'todo'), { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch {
        return [];
    }
}

export default defineLump(abstractionFinder({
    configUrl: import.meta.url,
    maxPendingAbstractions: 1,
    scanDirectories,
    backlogItemsDir,
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    scanCommand:
        'npx fallow dupes -w @lumpcode/cli --mode semantic --format json > packages/apps/cli/cli.dupes.json < /dev/null',
    workflow: async ({ agent, workspacePath }) => {
        const before = new Set(await listTodoFolders(workspacePath));
        const session = await agent.session();
        mustSucceed(await session.prompt(`
Follow @.agents/skills/find-cli-abstractions/SKILL.md in file mode.
The backlogItemsDir is @${backlogItemsDir}.
You can use @packages/apps/cli/cli.dupes.json to help you find repetitions.
        `.trim()));
        const created = (await listTodoFolders(workspacePath)).find((name) => !before.has(name));
        return {
            succeeded: true,
            commitMessage: created
                ? `chore(abstractions): propose ${created}`
                : 'chore(abstractions): propose CLI abstraction',
        };
    },
}));
