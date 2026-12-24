import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    contexts: ephemeralContextListFn(),
    workflow: reportWorkflow({
        lumpName: 'polisher',
        skill: '.agents/skills/polisher/SKILL.md',
        task: 'make the one change it describes',
        check: ALL_UNITS_VALIDATE_COMMAND,
    }),
});
