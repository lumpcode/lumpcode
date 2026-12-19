import fs from 'node:fs';

import { defineConfig, matchFiles, retryUntilGreen } from 'lumpcode';

export default defineConfig({
    agent: { command: 'claude-code' },
    maximumNumberOfConcurrentBranches: 5,
    contexts: matchFiles(({ isDir, path }) => {
        if (isDir) return null;
        if (!path.endsWith('.ts') || path.endsWith('.test.ts') || path.endsWith('.d.ts')) {
            return null;
        }
        if (!path.startsWith('src/')) return null;
        const testPath = path.replace(/\.ts$/, '.test.ts');
        if (fs.existsSync(testPath)) return null;
        return { name: path.replaceAll('/', '_').replace(/\.ts$/, ''), variables: { SOURCE: path } };
    }),
    async workflow({ context, agent, shell }) {
        const source = String(context.variables.SOURCE);
        const session = await agent.session();
        const green = await retryUntilGreen({
            session,
            shell,
            prompt: [
                `Write a thorough Vitest suite for the module at @${source}.`,
                'Save it next to it as a `.test.ts` file. Aim for branch coverage on exported functions.',
            ].join(' '),
            check: 'npm test',
        });
        if (!green.succeeded) {
            return { push: false, message: `Tests for ${source} still red. Try again next pass.` };
        }
        return { message: `Tests for ${source} green.` };
    },
});
