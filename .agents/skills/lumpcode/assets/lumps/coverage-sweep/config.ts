import fs from 'node:fs';

import { defineConfig } from '@lumpcode/cli-utils';
import { retryUntilGreen } from '@lumpcode/recipes';

export default defineConfig({
    command: 'cursor',
    maximumNumberOfConcurrentBranches: 5,
    contextMatchFn({ codeBasePath }) {
        const { isDir, path } = codeBasePath;
        if (isDir) return null;
        if (!path.endsWith('.ts') || path.endsWith('.test.ts') || path.endsWith('.d.ts')) {
            return null;
        }
        if (!path.startsWith('src/')) return null;
        const testPath = path.replace(/\.ts$/, '.test.ts');
        if (fs.existsSync(testPath)) return null;
        return {
            contextName: path.replaceAll('/', '_').replace(/\.ts$/, ''),
            filePathVariableName: 'SOURCE',
        };
    },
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
