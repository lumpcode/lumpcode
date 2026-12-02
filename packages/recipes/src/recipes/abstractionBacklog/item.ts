import path from 'node:path';

import { pathExists } from '@lumpcode/core';

import type { BacklogPaths } from '../../kit';
import type { BaseBacklogItem } from '../../types';
import type { BacklogItemResolution } from '../backlog';

type AbstractionBacklogContextVariables = {
    TASK_NAME: string;
    TASK: string;
    BACKLOG_ITEMS_DIR: string;
    BACKLOG_ITEM_DIR: string;
    REQ_FILE?: string;
};

export function abstractionImplementationPrompt(context: { variables: unknown }): string {
    const vars = context.variables as AbstractionBacklogContextVariables;
    const { REQ_FILE, TASK_NAME, TASK } = vars;
    return `
                        Implement the abstraction described in @${REQ_FILE}.
                        
                        Backlog item: ${TASK_NAME}
                        Task summary:
                        ${TASK}
                        
                        Requirements:
                        - Materialize the abstraction as a new util following existing conventions in the codebase.
                        - Refactor all call sites to import the new util.
                        - Net line count must go down after the refactor (removed duplication minus new util code, excluding the new unit test file). Do not extract one-off logic or move code without deleting repetition.
                        - Include unit tests for the new util.
                        `.trim();
}

export async function resolveAbstractionBacklogItem(input: {
    item: BaseBacklogItem;
    paths: BacklogPaths;
    projectRoot: string;
}): Promise<BacklogItemResolution<'implementation'>> {
    const { item, paths, projectRoot } = input;
    const itemReqPath = path.join(paths.backlogItemsDir, 'todo', item.name, 'requirements.md');
    const hasReq = await pathExists(path.join(projectRoot, itemReqPath));
    if (!hasReq) {
        return { ignored: true };
    }

    return {
        stage: 'implementation',
        variables: {
            REQ_FILE: itemReqPath,
        },
    };
}
