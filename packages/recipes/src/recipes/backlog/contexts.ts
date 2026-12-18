import path from 'node:path';

import type { ContextsFn, JsonObject, LumpVariables } from '@lumpcode/cli-utils';
import type { MaybePromise } from '@lumpcode/core';

import { folderBacklogContexts, type BacklogPaths } from '../../kit';
import type { BaseBacklogItem } from '../../types';
import {
    BACKLOG_ITEM_DIR_VAR,
    BACKLOG_ITEMS_DIR_VAR,
    BACKLOG_STAGE_VAR,
    BACKLOG_TASK_NAME_VAR,
    BACKLOG_TASK_VAR,
    type BacklogItemResolution,
} from './types';

function isIgnoredResolution<StageName extends string>(
    resolution: BacklogItemResolution<StageName>,
): resolution is { ignored: true } {
    return 'ignored' in resolution && resolution.ignored === true;
}

export function backlogContexts<
    Item extends BaseBacklogItem,
    V extends LumpVariables = LumpVariables,
    StageName extends string = string,
>(options: {
    projectRoot: string;
    paths: BacklogPaths;
    includeUmbrellaParents?: boolean;
    parseItem?: (item: BaseBacklogItem, folderName: string, raw: unknown) => Item;
    resolveItem(input: {
        item: Item;
        paths: BacklogPaths;
        discoveryBranch: string;
    }): MaybePromise<BacklogItemResolution<StageName>>;
}): ContextsFn<JsonObject, V> {
    const { projectRoot, paths, includeUmbrellaParents, parseItem, resolveItem } = options;
    const absoluteBacklogItemsDir = path.join(projectRoot, paths.backlogItemsDir);

    return async (input) => {
        const listFn = folderBacklogContexts<Item, V>({
            backlogItemsDir: absoluteBacklogItemsDir,
            includeUmbrellaParents,
            parseItem,
            async parseContext(item, folderName) {
                const resolution = await resolveItem({
                    item,
                    paths,
                    discoveryBranch: input.discoveryBranch,
                });

                if (isIgnoredResolution(resolution)) {
                    return { ignored: true };
                }

                const {
                    stage,
                    contextName,
                    variables,
                    additionalDependsOnContexts,
                } = resolution;

                const dependsOnContexts = [
                    ...(item.dependsOn ?? []),
                    ...(additionalDependsOnContexts ?? []),
                ];

                const backlogItemDir = path.join(
                    paths.backlogItemsDir,
                    'todo',
                    folderName,
                );

                return {
                    parsed: {
                        name: contextName ?? item.name,
                        variables: {
                            [BACKLOG_TASK_NAME_VAR]: item.name,
                            [BACKLOG_TASK_VAR]: item.task,
                            [BACKLOG_ITEMS_DIR_VAR]: paths.backlogItemsDir,
                            [BACKLOG_ITEM_DIR_VAR]: backlogItemDir,
                            [BACKLOG_STAGE_VAR]: stage,
                            ...variables,
                        },
                        options: {
                            priority: item.priority,
                            dependsOnContexts:
                                dependsOnContexts.length > 0 ? dependsOnContexts : undefined,
                        },
                    },
                };
            },
        });
        return listFn(input);
    };
}
