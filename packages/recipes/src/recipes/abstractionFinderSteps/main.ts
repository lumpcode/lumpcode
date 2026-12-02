import path from 'node:path';

import {
    defineConfig,
    normalizeSteps,
    type CommandFn,
    type GetContextListFn,
    type LumpJsConfig,
    type LumpJsConfigSteps,
    type LumpVariables,
    type StepVariables,
} from '@lumpcode/cli-utils';
import type { CommandDescriptor } from '@lumpcode/core';

import { defineRecipe } from '../../types';
import {
    abstractionFinderContextList,
    assertProjectRelativeBacklogItemsDir,
    buildFinderPrompt,
} from '../abstractionFinder/finder';
import {
    ephemeralContextListFn,
    listTodoRelativeDirs,
    projectRootFromConfigUrl,
    shellCommand,
} from '../../kit';

export type AbstractionFinderScanCommand<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = string | CommandDescriptor | CommandFn<V, SV>;

export type AbstractionFinderStepsOptions<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = {
    /** Lump config module URL — pass `import.meta.url` from `config.ts`. */
    configUrl: string | URL;
    scanDirectories?: string[];
    /** Optional util output directory (project-root-relative). Defaults to the first scan directory. */
    utilDir?: string;
    customPrompt?(): string;
    /** Max unmerged items under `backlogItemsDir/todo/`. Finder emits one context per tick while under the cap. */
    maxPendingAbstractions?: number;
    backlogItemsDir: string;
    /** Optional scanner command prepended before the prompt (e.g. a dupes report). */
    scanCommand?: AbstractionFinderScanCommand<V, SV>;
} & Omit<
    LumpJsConfig<V, SV>,
    'contextListJson' | 'contextMatchFn' | 'getContextListFn' | 'prompt' | 'workflow'
>;

function scanCommandStep<
    V extends LumpVariables,
    SV extends StepVariables,
>(scanCommand: AbstractionFinderScanCommand<V, SV>): LumpJsConfigSteps<V, SV>[number] {
    if (typeof scanCommand === 'function') {
        return { commandFn: scanCommand };
    }
    if (typeof scanCommand === 'string') {
        return { commandFn: () => shellCommand(scanCommand) };
    }
    return { commandFn: () => scanCommand };
}

export const abstractionFinderSteps = defineRecipe(function abstractionFinderSteps<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
>(options: AbstractionFinderStepsOptions<V, SV>): LumpJsConfig<V, SV> {
    const {
        configUrl,
        maxPendingAbstractions = 5,
        scanDirectories,
        utilDir,
        customPrompt,
        backlogItemsDir,
        scanCommand,
        steps: stepsOverride,
        ...rest
    } = options;

    assertProjectRelativeBacklogItemsDir(backlogItemsDir);

    const projectRoot = projectRootFromConfigUrl(configUrl);

    const agentSteps = stepsOverride ?? buildFinderPrompt({
        backlogItemsDir,
        scanDirectories,
        utilDir,
        customPrompt,
    });

    const steps: LumpJsConfigSteps<V, SV> = [
        ...(scanCommand === undefined ? [] : [scanCommandStep<V, SV>(scanCommand)]),
        ...normalizeSteps<V, SV>({
            prompt: undefined,
            jsSteps: agentSteps,
        }),
    ];

    return defineConfig<V, SV>({
        ...rest,
        getContextListFn: abstractionFinderContextList<V>({
            projectRoot,
            backlogItemsDir,
            maxPendingAbstractions,
        }),
        steps,
    });
});
