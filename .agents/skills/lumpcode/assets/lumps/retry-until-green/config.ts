import { defineConfig } from '@lumpcode/cli-utils';
import { retryUntilGreen } from '@lumpcode/recipes';

export default defineConfig({
    command: 'cursor',
    contextListJson: {
        FILE: 'src/{NAME}.ts',
    },
    async workflow({ context, agent, shell }) {
        const session = await agent.session();
        const green = await retryUntilGreen({
            session,
            shell,
            prompt: `Improve the types in @${context.variables.FILE}. Keep existing behavior. Do not weaken tests.`,
            check: 'npm test',
        });
        return {
            succeeded: green.succeeded,
            message: green.succeeded
                ? `npm test green after ${green.attempts} check(s).`
                : 'npm test still red after 3 fixes.',
        };
    },
});
