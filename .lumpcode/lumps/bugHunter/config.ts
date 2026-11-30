import {
    type CursorPresetLumpVariables,
    type CursorPresetStepVariables,
} from '@lumpcode/cli-utils';
import { mustSucceed, projectRootFromConfigUrl } from '@lumpcode/recipes';

import { shouldRunBugHunter, utcDateContextName } from '../../helpers/workerQueue';
import { defineLump } from '../../templates/main';

const projectRoot = projectRootFromConfigUrl(import.meta.url);

export default defineLump<CursorPresetLumpVariables, CursorPresetStepVariables>({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    lumpVariables: { model: 'grok-4.7-xhigh' },
    async getContextListFn() {
        if (!(await shouldRunBugHunter(projectRoot))) {
            return [];
        }
        const name = utcDateContextName();
        return [{ name, variables: { CONTEXT_DATE: name } }];
    },
    async workflow({ agent, context }) {
        const date = String(context.variables.CONTEXT_DATE);
        mustSucceed(await agent.prompt(`
Follow @.agents/skills/bug-hunter/SKILL.md
Context date: ${date}

File the bugs you can show. Do not fix them in this run.
        `.trim()));
        return { message: `Filed bugs for ${date}.` };
    },
});
