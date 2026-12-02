import path from 'node:path';

import {
    type LumpJsConfig,
    type LumpVariables,
    type StepVariables,
} from '@lumpcode/cli-utils';
import { pathExists } from '@lumpcode/core';

import {
    projectRootFromConfigUrl,
    resolveImplValidateCommand,
    retryUntilGreenSteps,
    type BacklogPaths,
    type ValidationCommandFn,
} from '../../kit';
import { defineRecipe, type BaseBacklogItem } from '../../types';
import { type BacklogItemResolution } from '../backlog';
import { backlogSteps } from '../backlogSteps';
import {
    abstractionImplementationPrompt,
    resolveAbstractionBacklogItem,
} from '../abstractionBacklog/item';

export type AbstractionBacklogStepsOptions<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = {
    implValidateCommand?: ValidationCommandFn<V, SV> | string;
    /** Lump config module URL — pass `import.meta.url` from `config.ts`. */
    configUrl: string | URL;
    implSteps?: LumpJsConfig<V, SV>['steps'];
} & Omit<
    LumpJsConfig<V, SV>,
    'contextListJson' | 'contextMatchFn' | 'getContextListFn' | 'prompt' | 'steps' | 'workflow'
>;

export const abstractionBacklogSteps = defineRecipe(function abstractionBacklogSteps<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
>(options: AbstractionBacklogStepsOptions<V, SV>): LumpJsConfig<V, SV> {
    const {
        implValidateCommand,
        configUrl,
        implSteps,
        ...rest
    } = options;

    const projectRoot = projectRootFromConfigUrl(configUrl);
    const runImplValidation = resolveImplValidateCommand<V, SV>(
        implValidateCommand ??
            'echo "No implementation validation command provided. I say, trust but verify, but well..."',
    );

    return backlogSteps<BaseBacklogItem, V, SV>({
        configUrl,
        resolveItem: ({ item, paths }) => resolveAbstractionBacklogItem({
            item,
            paths,
            projectRoot,
        }),
        stages: {
            implementation: {
                completion: 'moveToDone',
                steps: retryUntilGreenSteps<V, SV>({
                    steps: implSteps ?? [{
                        promptFn({ context: ctx }) {
                            return abstractionImplementationPrompt(ctx);
                        },
                    }],
                    validationCommandFn: runImplValidation,
                }),
            },
        },
        ...rest,
    });
});
