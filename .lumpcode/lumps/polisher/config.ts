import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

const REPORT = '.lumpcode/lumps/polisher/report.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    contexts: ephemeralContextListFn({
        variables: { REPORT },
    }),
    workflow: reportWorkflow({
        lumpName: 'polisher',
        skill: '.agents/skills/polisher/SKILL.md',
        path: REPORT,
        task: 'make the one change it describes',
        check: ALL_UNITS_VALIDATE_COMMAND,
    }),
});
