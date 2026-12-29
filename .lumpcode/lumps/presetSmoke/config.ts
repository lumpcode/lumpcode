import { mustSucceed, requireArtifact } from 'lumpcode';

import { defineLump } from '../../templates/main';

/** Swap to another preset tag (`claude-code`, `opencode`, `copilot`, …). A tag other than claude-code gets none of the template's Claude Code model, effort or permissions; grok sends no `--model` unless one is set. */
const command = 'grok';

const OVERVIEW_PROMPT =
    'What is this project about? Read @{README} (and any other obvious project docs if helpful). Write a quick overview in a new file at the project root called OVERVIEW.md.';

const FOLLOW_UP_PROMPT = 'Add a one-line summary at the top of OVERVIEW.md.';

export default defineLump({
    agent: { command },
    contexts: () => [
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
        // A second prompt in the same session: the preset must resume it, not create it again.
        mustSucceed(await session.prompt(FOLLOW_UP_PROMPT));
        const artifact = await requireArtifact({
            session,
            workspacePath,
            path: 'OVERVIEW.md',
        });
        return {
            succeeded: artifact.succeeded,
            message: artifact.succeeded ? 'Wrote OVERVIEW.md.' : 'Missing OVERVIEW.md.',
            commitMessage: 'chore(presetSmoke): write OVERVIEW.md',
        };
    },
    verbose: true,
    keepHistory: true,
    /** Flip to `false` for one `lumpcode run presetSmoke`. */
    disabled: true,
});
