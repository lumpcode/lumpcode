import fs from 'node:fs/promises';
import path from 'node:path';

import { defineConfig, readYamlList, projectRootFromConfigUrl } from 'lumpcode';

import {
    BACKLOG_LANES,
    isUnblockedIdea,
    laneTodoDir,
    utcDateContextName,
} from '../../helpers/workerQueue';
import {
    IDEAS_FILE,
    launchIdeasToBacklogCloudAgent,
} from './launchIdeasCloudAgent';

const MAX_TODOS_PER_LANE = 3;

type IdeaEntry = {
    name?: unknown;
    task?: unknown;
    blocked?: unknown;
    /** Lower = more important; optional on IDEAS.yaml entries. */
    priority?: unknown;
};

const configUrl = import.meta.url;
const projectRoot = projectRootFromConfigUrl(configUrl);
const ideasPath = path.join(projectRoot, IDEAS_FILE);

async function countTodoDirs(todoDir: string): Promise<number> {
    try {
        const entries = await fs.readdir(todoDir, { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory()).length;
    } catch {
        return 0;
    }
}

/** Every lane above 3 todo directories. Any directory counts; this is not LANE_TODO_CAP. */
async function allLanesOverTodoCap(): Promise<boolean> {
    const counts = await Promise.all(
        BACKLOG_LANES.map((lane) => countTodoDirs(path.join(projectRoot, laneTodoDir(lane)))),
    );
    return counts.every((count) => count > MAX_TODOS_PER_LANE);
}

export default defineConfig({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    disabled: allLanesOverTodoCap,
    commitMessage: ({ context }) => `chore(triage): launch ideasToBacklog for ${String(context.variables.CONTEXT_DATE ?? context.name)}`,
    async contexts() {
        const entries = await readYamlList<IdeaEntry>(ideasPath);
        if (!entries.some(isUnblockedIdea)) {
            return [];
        }
        const name = utcDateContextName();
        return [
            {
                name,
                variables: {
                    IDEAS_FILE,
                    CONTEXT_DATE: name,
                },
            },
        ];
    },
    async workflow({ context, log, projectRoot: runRoot, workspacePath }) {
        const result = await launchIdeasToBacklogCloudAgent({
            cwd: workspacePath,
            projectRoot: runRoot,
            contextName: context.name,
        });
        const message = result.launched
            ? `[ideasToBacklog] Launched cloud agent on ${result.branchName} (continue in Cursor Agents)`
            : `[ideasToBacklog] ${result.reason}`;
        log(message);
        return { message };
    },
});
