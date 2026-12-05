import { ephemeralContextListFn } from '@lumpcode/recipes';

import { explanationWorkflow } from '../../helpers/explanationWorkflow';
import { defineLump } from '../../templates/main';

const EXPLANATION = '.lumpcode/lumps/trimmer/explanation.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    lumpVariables: { model: 'grok-4.7-xhigh' },
    getContextListFn: ephemeralContextListFn({
        variables: { EXPLANATION },
    }),
    workflow: explanationWorkflow({
        skill: '.agents/skills/trimmer/SKILL.md',
        path: EXPLANATION,
        task: 'make the one removal it describes',
        check: 'npm run build && npm run check-types',
    }),
});
