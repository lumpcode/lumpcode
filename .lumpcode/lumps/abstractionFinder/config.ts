import { abstractionFinder } from '@lumpcode/recipes';

import { defineLump } from '../../templates/main';

const scanDirectories = ['packages/apps/cli'];
const backlogItemsDir = '.lumpcode/lumps/abstractionImplementer/backlogItems';

export default defineLump(abstractionFinder({
    configUrl: import.meta.url,
    maxPendingAbstractions: 1,
    scanDirectories,
    backlogItemsDir,
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    scanCommand:
        'npx fallow dupes -w @lumpcode/cli --mode semantic --format json > packages/apps/cli/cli.dupes.json < /dev/null',
    workflow: async ({ agent }) => {
        const session = await agent.session();
        await session.prompt(`
/find-cli-abstractions in file mode, the backlogItemsDir is @${backlogItemsDir}
You can use @packages/apps/cli/cli.dupes.json to help you find repetitions.
        `.trim());
        return { succeeded: true };
    },
}));
