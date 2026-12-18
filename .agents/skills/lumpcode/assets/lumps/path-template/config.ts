import { defineConfig, fromPathTemplate } from 'lumpcode';

// One context per component folder: {NAME} captures the folder name, and
// $upperFirst{NAME} requires the .tsx file to be named UpperFirst(NAME).
export default defineConfig({
    agent: { command: 'copilot' },
    contexts: fromPathTemplate({
        COMPONENT: 'src/components/{NAME}/$upperFirst{NAME}.tsx',
        TEST: 'src/components/{NAME}/{NAME}.test.ts',
    }),
    async workflow({ context, agent }) {
        const { COMPONENT, TEST } = context.variables;
        const result = await agent.prompt(
            `Tighten the types in @${COMPONENT} and add any missing assertions to @${TEST}.`,
        );
        if (!result.succeeded) {
            return { push: false, message: 'The agent failed. Try again next pass.' };
        }
    },
});
