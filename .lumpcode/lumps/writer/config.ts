import { ephemeralContextListFn } from '@lumpcode/recipes';

import { explanationWorkflow } from '../../helpers/explanationWorkflow';
import { defineLump } from '../../templates/main';

const EXPLANATION = '.lumpcode/lumps/writer/explanation.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    lumpVariables: { model: 'grok-4.7-xhigh' },
    disabled: true,
    getContextListFn: ephemeralContextListFn({
        variables: { EXPLANATION },
    }),
    workflow: explanationWorkflow({
        skill: '.agents/skills/writer/SKILL.md',
        path: EXPLANATION,
        task: 'make the one wording change it describes',
        extraReading: [
            '.agents/memory/writing/docs.md',
            '.agents/memory/writing/website.md',
        ],
    }),
});
