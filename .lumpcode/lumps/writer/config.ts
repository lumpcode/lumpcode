import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { defineLump } from '../../templates/main';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    contexts: ephemeralContextListFn(),
    workflow: reportWorkflow({
        lumpName: 'writer',
        skill: '.agents/skills/writer/SKILL.md',
        task: 'land the full page audit and fixes it describes',
        commitType: 'docs',
        extraReading: [
            '.agents/memory/writing/docs.md',
            '.agents/memory/writing/website.md',
        ],
        allowNoChange: true,
    }),
});
