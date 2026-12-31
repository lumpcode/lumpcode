import { access } from 'node:fs/promises';
import path from 'node:path';

import {
    type LumpVariables,
    type WorkflowFn,
    defaultImplPrompt,
    featureBacklog,
    projectRootFromConfigUrl,
    retryUntilGreen,
    type FeatureBacklogPromptInput,
} from 'lumpcode';

import { backlogCommitMessage } from '../../helpers/commitMessages';
import { learningsPrompts, repoTestImplPrompt } from '../../helpers/learningsPrompts';
import { defineLump } from '../../templates/main';

const projectRoot = projectRootFromConfigUrl(import.meta.url);

async function existingExpectPaths(itemDir: string, fileNames: string[]): Promise<string[]> {
    if (!itemDir) {
        return [];
    }
    const found: string[] = [];
    for (const fileName of fileNames) {
        const relativePath = `${itemDir}/${fileName}`;
        try {
            await access(path.join(projectRoot, relativePath));
            found.push(relativePath);
        } catch {
            // not there: try the next name
        }
    }
    return found;
}

type BacklogPrompt = (
    input: FeatureBacklogPromptInput<LumpVariables>,
) => Promise<string>;

function stagePrompt(promptFn: typeof defaultImplPrompt): BacklogPrompt {
    return (input) => Promise.resolve(promptFn(input));
}

type BacklogPromptInput = FeatureBacklogPromptInput<LumpVariables>;

function itemDir(input: BacklogPromptInput): string {
    return String(input.context.variables.BACKLOG_ITEM_DIR ?? '');
}

/** testImpl reads expect-test.yml (the tests' scope), else expect.yml. */
async function testImplPrompt(input: BacklogPromptInput) {
    const prompt = repoTestImplPrompt(input);
    const [expectPath] = await existingExpectPaths(itemDir(input), ['expect-test.yml', 'expect.yml']);
    if (!expectPath) {
        return prompt;
    }
    return `${prompt}

Read @${expectPath} and prefer the listed files; treat line estimates as an upper-bound guide, never as a quota to pad with redundant or low-signal tests.`;
}

/**
 * impl reads expect.yml. Without a testImpl stage (tickets inherit their parent's stages),
 * no earlier stage wrote the tests, so impl also reads expect-test.yml and writes them.
 */
async function implPrompt(input: BacklogPromptInput) {
    const prompt = await stagePrompt(defaultImplPrompt)(input);
    const stages = String(input.context.variables.WORKFLOW ?? '').split(',');
    const [expectPath] = await existingExpectPaths(itemDir(input), ['expect.yml']);
    const [testExpectPath] = stages.includes('testImpl')
        ? []
        : await existingExpectPaths(itemDir(input), ['expect-test.yml']);
    const lines = [prompt];
    if (expectPath) {
        lines.push(
            `Read @${expectPath} and try to match that expectation if possible: prefer the listed files and stay close to the line estimates.`,
        );
    }
    if (testExpectPath) {
        lines.push(
            `Read @${testExpectPath}: it lists the tests this item needs. Write every listed test case, then make them pass.`,
        );
    }
    return lines.join('\n\n');
}

/**
 * The reviewer is a second agent session: it has not seen the implementation, reads the
 * change against the spec, and fixes what it finds before the checks run.
 */
function reviewPrompt(input: BacklogPromptInput): string {
    const dir = itemDir(input);
    const stage = String(input.context.variables.BACKLOG_STAGE ?? 'impl');
    return `You review a change another agent just made for the backlog item in @${dir}, before the checks run. You did not write it: read it with fresh eyes.

1. Read the spec: @${dir}/desc.yml, then requirements.md, expect.yml and expect-test.yml in that folder (the parent item's copy when this item has none), and every parent decision they cite. Read AGENTS.md and the memory files it points to for the areas the change touches.
2. Read the whole change: \`git status\` and \`git diff HEAD\` (nothing is committed yet), and every new file.
3. Answer each question with evidence from the code (file:line):
   - Which guarantee of the spec can another process, a crash (kill -9), a timeout or a signal break? Walk through each interleaving that matters.
   - Which existing code, outside the files the change touches, now breaks a rule the spec adds (for example a push outside the git lock, a write to a tracked file, user code loaded in the wrong process)? Search for it.
   - Does each guarantee have a test that attacks it, a race or a crash included? Are there any low-signal or redundant tests (constant-mirroring assertions, internal-constant checks, tests that only call a test-local stub/helper, a helper's edge-case matrix repeated in callers, or duplicate/copy-pasted sibling tests)? A test must check real behavior of the module under test, not constants or the code's shape.
   - Where is the spec ambiguous or silent, and which choice did the change make? Is it the one the spec's other decisions imply?
   - Does anything the spec asks for miss, or does the change do something the spec does not ask for?
   - Can any new abstraction, helper, option, or branch be deleted or simplified without weakening a spec guarantee?
   - Is any parameter or option drilled through callers (or forced onto users) when the leaf could read it directly from its source of truth?
4. Fix every real problem you find in the working tree (with a test that fails without the fix), delete any low-signal or redundant tests you found, and simplify or remove any unnecessary abstraction or branch. Do not rewrite what is already simple and correct, and do not commit.
5. Add a "## Review" section to @${dir}/learnings.md (this is the ${stage} stage): each problem found, its cause (spec gap, ambiguous spec, or implementation error) and its fix; then the questions you checked and found sound, one line each.`;
}

const validateCommand = [
    'npm run build',
    'npm run check-types',
    'npm run lint',
    'npm run test -w=@lumpcode/cli',
    // The unit tests run the TypeScript source; only E2E runs the ncc bundle and the bins.
    'npm run test:e2e:ci -w=@lumpcode/cli',
].join(' && ');

const MAX_FIX_ATTEMPTS = 3;

const prompts = learningsPrompts({
    testImpl: testImplPrompt,
    impl: implPrompt,
});

/** impl: implement, then review in a second session, then the checks, fixed by the reviewer. */
const implWithReview: WorkflowFn<LumpVariables> = async (workflowInput) => {
    const promptInput = { context: workflowInput.context, lumpVariables: workflowInput.lumpVariables };
    const implementer = await workflowInput.agent.session();
    await implementer.prompt(await (prompts.impl as BacklogPrompt)(promptInput));
    const reviewer = await workflowInput.agent.session();
    await reviewer.prompt(reviewPrompt(promptInput), { label: 'review' });
    // The reviewer changed the code last, so it fixes the checks: the implementer could undo a
    // review fix it never saw to make a test pass.
    const loop = await retryUntilGreen({
        session: reviewer,
        shell: workflowInput.shell,
        check: validateCommand,
        maxAttempts: MAX_FIX_ATTEMPTS,
    });
    return loop.succeeded
        ? { succeeded: true, message: 'Reviewed; checks passed.' }
        : { succeeded: false, message: `Reviewed; tests still red after ${MAX_FIX_ATTEMPTS} attempts.` };
};

export default defineLump(featureBacklog<
    LumpVariables
>({
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 3,
    verbose: true,
    keepHistory: true,
    implValidateCommand: validateCommand,
    maxAttempts: MAX_FIX_ATTEMPTS,
    prompts,
    workflows: { impl: implWithReview },
    commitMessage: backlogCommitMessage('feat'),
    timeoutMillis: 1000 * 60 * 60 * 4, // 4 hours
}));
