import { access } from 'node:fs/promises';
import path from 'node:path';

import {
    type CursorPresetLumpVariables,
} from '@lumpcode/cli-utils';
import {
    defaultImplPrompt,
    defaultTestImplPrompt,
    featureBacklog,
    projectRootFromConfigUrl,
    type FeatureBacklogPromptInput,
} from '@lumpcode/recipes';

import { learningsPrompts } from '../../helpers/learningsPrompts';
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
    input: FeatureBacklogPromptInput<CursorPresetLumpVariables>,
) => Promise<string>;

function stagePrompt(promptFn: typeof defaultTestImplPrompt): BacklogPrompt {
    return (input) => Promise.resolve(promptFn(input));
}

type BacklogPromptInput = FeatureBacklogPromptInput<CursorPresetLumpVariables>;

function itemDir(input: BacklogPromptInput): string {
    return String(input.context.variables.BACKLOG_ITEM_DIR ?? '');
}

/** testImpl reads expect-test.yml (the tests' scope), else expect.yml. */
async function testImplPrompt(input: BacklogPromptInput) {
    const prompt = await stagePrompt(defaultTestImplPrompt)(input);
    const [expectPath] = await existingExpectPaths(itemDir(input), ['expect-test.yml', 'expect.yml']);
    if (!expectPath) {
        return prompt;
    }
    return `${prompt}

Read @${expectPath} and try to match that expectation if possible: prefer the listed files and stay close to the line estimates.`;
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

export default defineLump(featureBacklog<
    CursorPresetLumpVariables
>({
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 3,
    verbose: true,
    keepHistory: true,
    implValidateCommand: [
        'npm run build',
        'npm run check-types',
        'npm run test -w=@lumpcode/cli',
        // The unit tests run the TypeScript source; only E2E runs the ncc bundle and the bins.
        'npm run test:e2e:ci -w=@lumpcode/cli',
    ].join(' && '),
    prompts: learningsPrompts({
        testImpl: testImplPrompt,
        impl: implPrompt,
    }),
    timeoutMillis: 1000 * 60 * 60 * 4, // 4 hours
}));
