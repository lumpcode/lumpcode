import { abstractionBacklog } from '@lumpcode/recipes';

import { defineLump } from '../../templates/main';

export default defineLump(abstractionBacklog({
    baseBranch: 'dev',
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    discoveryBranch: 'dev',
}));
