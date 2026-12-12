import {
    defineConfig,
    type LumpJsConfig,
    type LumpVariables,
    type JsonObject,
} from '@lumpcode/cli-utils';
import type { WorkflowFn, WorkflowInput } from '@lumpcode/core';

import { projectRootFromConfigUrl, resolveBacklogPaths, setTaskDone } from '../../kit';
import { defineRecipe, type BaseBacklogItem } from '../../types';
import { backlogGetContextListFn } from './getContextListFn';
import type { BacklogOptions, BacklogStageDefinition } from './types';
import {
    BACKLOG_ITEMS_DIR_VAR,
    BACKLOG_STAGE_VAR,
} from './types';

async function runStageWorkflow<
    V extends LumpVariables,
    RV extends JsonObject,
    Stages extends Record<string, BacklogStageDefinition<V, RV>>,
>(input: {
    stages: Stages;
    workflowInput: WorkflowInput<V>;
}): Promise<Awaited<ReturnType<WorkflowFn<V, RV>>>> {
    const { stages, workflowInput } = input;
    const stageName = workflowInput.context.variables[BACKLOG_STAGE_VAR];
    if (typeof stageName !== 'string') {
        return { succeeded: true };
    }
    const stageDef = stages[stageName as Extract<keyof Stages, string>];
    if (!stageDef) {
        return { succeeded: true };
    }

    const result = await stageDef.workflow(workflowInput);
    if (stageDef.completion === 'moveToDone') {
        const itemsDir = workflowInput.context.variables[BACKLOG_ITEMS_DIR_VAR];
        if (typeof itemsDir === 'string' && itemsDir.length > 0) {
            await setTaskDone({
                workspacePath: workflowInput.workspacePath,
                context: workflowInput.context,
            });
        }
    }
    return result;
}

export const backlog = defineRecipe(function backlog<
    Item extends BaseBacklogItem,
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
    Stages extends Record<string, BacklogStageDefinition<V, RV>> = Record<
        string,
        BacklogStageDefinition<V, RV>
    >,
>(options: BacklogOptions<Item, V, RV, Stages>): LumpJsConfig<V, RV> {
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

    return defineConfig<V, RV>({
        getContextListFn: backlogGetContextListFn<Item, V, Extract<keyof Stages, string>>({
            projectRoot,
            paths,
            includeUmbrellaParents,
            parseItem,
            resolveItem,
        }),
        workflow: (workflowInput) => runStageWorkflow<V, RV, Stages>({
            stages,
            workflowInput,
        }),
        ...rest,
    });
});
