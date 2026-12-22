import { ephemeralContextListFn } from 'lumpcode';

import { explanationWorkflow } from '../../helpers/explanationWorkflow';
import { defineLump } from '../../templates/main';

const EXPLANATION = '.lumpcode/lumps/trimmer/explanation.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    agent: { model: 'grok-4.7-xhigh' },
    contexts: ephemeralContextListFn({
        variables: { EXPLANATION },
    }),
    workflow: explanationWorkflow({
        skill: '.agents/skills/trimmer/SKILL.md',
        path: EXPLANATION,
        task: 'make the one removal it describes',
        check: 'npm run build && npm run check-types && npm run lint',
    }),
});
