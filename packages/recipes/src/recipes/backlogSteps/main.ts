import path from 'node:path';

import {
    defineConfig,
    normalizeSteps,
    type Context,
    type GetContextListFn,
    type LumpJsConfig,
    type LumpJsConfigSteps,
    type LumpVariables,
    type StepVariables,
} from '@lumpcode/cli-utils';
import type { MaybePromise } from '@lumpcode/core';

import {
    folderBacklogContexts,
    folderSetTaskDoneStep,
    projectRootFromConfigUrl,
    resolveBacklogPaths,
    type BacklogPaths,
} from '../../kit';
import { BaseBacklogItem, defineRecipe } from '../../types';
import { backlogGetContextListFn } from '../backlog/getContextListFn';

import type {
    BacklogItemResolution,
    BacklogStageStepsDefinition,
    BacklogStepsOptions,
} from '../backlog/types';
import {
    BACKLOG_ITEM_DIR_VAR,
    BACKLOG_ITEMS_DIR_VAR,
    BACKLOG_STAGE_VAR,
    BACKLOG_TASK_NAME_VAR,
    BACKLOG_TASK_VAR,
} from '../backlog/types';


function buildStageSteps<
    V extends LumpVariables,
    SV extends StepVariables,
    Stages extends Record<string, BacklogStageStepsDefinition<V, SV>>,
>(
    stages: Stages,
    stageName: Extract<keyof Stages, string>,
): LumpJsConfigSteps<V, SV> {
    const stageDef = stages[stageName];
    if (!stageDef) {
        return [];
    }

    const normalized = normalizeSteps<V, SV>({
        prompt: undefined,
        jsSteps: stageDef.steps,
    });

    if (stageDef.completion === 'moveToDone') {
        return [
            ...normalized,
            folderSetTaskDoneStep<V, SV>({
                itemsDirVarName: BACKLOG_ITEMS_DIR_VAR,
            }),
        ];
    }

    return normalized;
}

export function backlogSteps<
    Item extends BaseBacklogItem,
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
    Stages extends Record<string, BacklogStageStepsDefinition<V, SV>> = Record<
        string,
        BacklogStageStepsDefinition<V, SV>
    >,
>(options: BacklogStepsOptions<Item, V, SV, Stages>): LumpJsConfig<V, SV> {
    const {
        configUrl,
        backlogItemsDir: backlogItemsDirOverride,
        includeUmbrellaParents,
        stages,
        parseItem,
        resolveItem,
        ...rest
    } = options;

    const paths = resolveBacklogPaths(configUrl, {
        backlogItemsDir: backlogItemsDirOverride,
    });
    const projectRoot = projectRootFromConfigUrl(configUrl);

    return defineConfig<V, SV>({
        getContextListFn: backlogGetContextListFn<Item, V, Extract<keyof Stages, string>>({
            projectRoot,
            paths,
            includeUmbrellaParents,
            parseItem,
            resolveItem,
        }),
        steps: [
            ({ context }) => {
                const ctx = context as Context;
                const stageName = ctx.variables[BACKLOG_STAGE_VAR];
                if (typeof stageName !== 'string') {
                    return [];
                }
                return buildStageSteps<V, SV, Stages>(
                    stages,
                    stageName as Extract<keyof Stages, string>,
                );
            },
        ],
        ...rest,
    });
}

export const backlogRecipe = defineRecipe(backlogSteps);
