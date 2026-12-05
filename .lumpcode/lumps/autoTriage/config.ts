import {
    type CursorPresetLumpVariables,
    type CursorPresetStepVariables,
} from '@lumpcode/cli-utils';
import { mustSucceed, projectRootFromConfigUrl, retryUntilGreen } from '@lumpcode/recipes';

import { shouldRunAutoTriage, utcDateContextName } from '../../helpers/workerQueue';
import { defineLump } from '../../templates/main';

const projectRoot = projectRootFromConfigUrl(import.meta.url);

export default defineLump<CursorPresetLumpVariables, CursorPresetStepVariables>({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    lumpVariables: { model: 'claude-opus-5-5-high' },
    async getContextListFn() {
        if (!(await shouldRunAutoTriage(projectRoot))) {
            return [];
        }
        const name = utcDateContextName();
        return [
            {
                name,
                variables: {
                    CONTEXT_DATE: name,
                    IDEAS_FILE: 'IDEAS.yaml',
                },
            },
        ];
    },
    async workflow({ agent, shell, context }) {
        const date = String(context.variables.CONTEXT_DATE);
        const ideasFile = String(context.variables.IDEAS_FILE);
        const session = await agent.session();
        mustSucceed(await session.prompt(`
Follow @.agents/skills/auto-triage/SKILL.md
Context date: ${date}
Ideas file: @${ideasFile}

Decide on your own. Do not ask the operator. File the items, then stop.
Leave every todo whose stages contain manualReq untouched.
        `.trim()));
        const check = await retryUntilGreen({
            session,
            shell,
            check: 'node .lumpcode/helpers/manualReqTodo.mjs',
            maxAttempts: 2,
        });
        if (check.succeeded) {
            return { message: `Triaged ideas for ${date}.` };
        }
        return { push: false, message: 'A manualReq todo was changed; not pushed.' };
    },
});
