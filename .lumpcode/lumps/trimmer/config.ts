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
        lumpName: 'trimmer',
        skill: '.agents/skills/trimmer/SKILL.md',
        task: 'make the one removal it describes',
        check: ALL_UNITS_VALIDATE_COMMAND,
    }),
});
