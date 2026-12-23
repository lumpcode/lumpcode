import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { defineLump } from '../../templates/main';

const REPORT = '.lumpcode/lumps/writer/report.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    contexts: ephemeralContextListFn({
        variables: { REPORT },
    }),
    workflow: reportWorkflow({
        lumpName: 'writer',
        skill: '.agents/skills/writer/SKILL.md',
        path: REPORT,
        task: 'make the one wording change it describes',
        extraReading: [
            '.agents/memory/writing/docs.md',
            '.agents/memory/writing/website.md',
        ],
    }),
});
