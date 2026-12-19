import { defineConfig, fromPathTemplate } from 'lumpcode';

const MAX_FIXES = 3;

// Implement, verify, then branch on the result: fix and verify again, ask a
// second agent to review, or hold the branch back. Plain loops and ifs.
export default defineConfig({
    agent: { command: 'claude-code' },
    contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
    async workflow({ context, agent, shell, log }) {
        const file = String(context.variables.FILE);
        const writer = await agent.session();
        await writer.prompt(
            `Implement or fix @${file} so the project tests pass. Do not weaken or skip tests.`,
        );

        let tests = await shell('npm test');
        for (let fix = 1; !tests.succeeded && fix <= MAX_FIXES; fix += 1) {
            log(`npm test red, fix ${fix}/${MAX_FIXES}`);
            await writer.prompt(
                [
                    `Verification failed. Fix the implementation for @${file} so \`npm test\` passes.`,
                    '',
                    'Verification output:',
                    '',
                    tests.output.slice(-4000),
                ].join('\n'),
                { label: `fix ${fix}/${MAX_FIXES}` },
            );
            tests = await shell('npm test');
        }

        if (!tests.succeeded) {
            return { push: false, message: `npm test still red after ${MAX_FIXES} fixes.` };
        }

        const changes = await shell('git status --porcelain');
        if (changes.output.trim() === '') {
            return { push: false, message: `Nothing to change in ${file}.` };
        }

        const reviewer = await agent.session('claude-code');
        await reviewer.prompt(
            `Review the uncommitted diff for @${file}. Fix real problems only, then run \`npm test\`.`,
        );
        const afterReview = await shell('npm test');
        return {
            succeeded: afterReview.succeeded,
            message: afterReview.succeeded ? 'Green after review.' : 'Review left npm test red.',
        };
    },
});
