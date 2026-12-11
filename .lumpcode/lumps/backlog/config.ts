import { access } from 'node:fs/promises';
import path from 'node:path';

import {
    type CursorPresetLumpVariables,
    type CursorPresetStepVariables,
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

async function existingExpectPath(itemDir: string, fileNames: string[]): Promise<string | undefined> {
    if (!itemDir) {
        return undefined;
    }
    for (const fileName of fileNames) {
        const relativePath = `${itemDir}/${fileName}`;
        try {
            await access(path.join(projectRoot, relativePath));
            return relativePath;
        } catch {
            // try the next name
        }
    }
    return undefined;
}

type BacklogPrompt = (
    input: FeatureBacklogPromptInput<CursorPresetLumpVariables>,
) => Promise<string>;

function stagePrompt(promptFn: typeof defaultTestImplPrompt): BacklogPrompt {
    return (input) => Promise.resolve(promptFn(input));
}

/** testImpl prefers expect-test.yml (the tests' scope), impl reads expect.yml. */
async function withExpectMatch(
    base: BacklogPrompt,
    input: FeatureBacklogPromptInput<CursorPresetLumpVariables>,
    fileNames: string[],
) {
    const prompt = await base(input);
    const expectPath = await existingExpectPath(
        String(input.context.variables.BACKLOG_ITEM_DIR ?? ''),
        fileNames,
    );
    if (!expectPath) {
        return prompt;
    }
    return `${prompt}

Read @${expectPath} and try to match that expectation if possible: prefer the listed files and stay close to the line estimates.`;
}

export default defineLump(featureBacklog<
    CursorPresetLumpVariables,
    CursorPresetStepVariables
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
        testImpl: (input) => withExpectMatch(stagePrompt(defaultTestImplPrompt), input, ['expect-test.yml', 'expect.yml']),
        impl: (input) => withExpectMatch(stagePrompt(defaultImplPrompt), input, ['expect.yml']),
    }),
    timeoutMillis: 1000 * 60 * 60 * 4, // 4 hours
}));
