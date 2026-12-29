import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    agent: { extraArgs: ['--effort', 'high'] },
    contexts: ephemeralContextListFn(),
    workflow: reportWorkflow({
        lumpName: 'bugHunter',
        skill: '.agents/skills/bug-hunter/SKILL.md',
        task: 'fix the one bug it describes with a regression test',
        commitType: 'fix',
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
    }),
});
