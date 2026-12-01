import { mustSucceed, requireArtifact } from '@lumpcode/recipes';

import { defineLump } from '../../templates/main';

/** Swap to another preset tag (`opencode`, `copilot`, …). `auto` is cursor/copilot only. */
const command = 'cursor';

const OVERVIEW_PROMPT =
    'What is this project about? Read @{README} (and any other obvious project docs if helpful). Write a quick overview in a new file at the project root called OVERVIEW.md.';

export default defineLump({
    lumpVariables: { model: 'auto' },
    getContextListFn: () => [
        {
            name: `overview-${Date.now()}`,
            variables: {
                README: 'README.md',
            },
        },
    ],
    async workflow({ agent, context, workspacePath }) {
        const readme = String(context.variables.README);
        const session = await agent.session(command);
        mustSucceed(await session.prompt(OVERVIEW_PROMPT.split('{README}').join(readme)));
        const artifact = await requireArtifact({
            session,
            workspacePath,
            path: 'OVERVIEW.md',
        });
        return {
            succeeded: artifact.succeeded,
            message: artifact.succeeded ? 'Wrote OVERVIEW.md.' : 'Missing OVERVIEW.md.',
        };
    },
    verbose: true,
    keepHistory: true,
    /** Flip to `false` for one `lumpcode run presetSmoke`. */
    disabled: false,
});
