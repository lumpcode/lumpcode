import { ephemeralContextListFn } from '@lumpcode/recipes';

import { explanationWorkflow } from '../../helpers/explanationWorkflow';
import { defineLump } from '../../templates/main';

const EXPLANATION = '.lumpcode/lumps/polisher/explanation.md';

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
        skill: '.agents/skills/polisher/SKILL.md',
        path: EXPLANATION,
        task: 'make the one change it describes',
        check: 'npm run build && npm run check-types',
    }),
});
