import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

const REPORT = '.lumpcode/lumps/bugHunter/report.md';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    agent: { extraArgs: ['--effort', 'high'] },
    contexts: ephemeralContextListFn({
        variables: { REPORT },
    }),
    workflow: reportWorkflow({
        lumpName: 'bugHunter',
        skill: '.agents/skills/bug-hunter/SKILL.md',
        path: REPORT,
        task: 'fix the one bug it describes with a regression test',
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
    }),
});
