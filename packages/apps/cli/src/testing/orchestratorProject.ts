import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { DueItem } from '../types/DueItem';
import type { GroupConfig } from '../types/GroupConfig';
import { execGit } from '../utils/execGit';
import { openDueQueue } from '../utils/orchestratorTick';
import { readProjectLocalConfig } from '../utils/readProjectLocalConfig';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from './executorProject';

/** A lump config with fixed contexts (name, priority) and a no-op workflow; extra fields are pasted as is. */
export function contextsLumpConfig(input: { contexts: Array<[string, number]>; extra?: string }): string {
    const list = input.contexts.map(([name, priority]) => ({ name, variables: {}, options: { priority } }));
    return `export default {
  getContextListFn: () => ${JSON.stringify(list)},
${input.extra ?? ''}
  async workflow() {
    return { message: 'noop' };
  },
};
`;
}

/**
 * An orchestrator test project: the executor project (bare remote under `os.tmpdir()`, dedicated
 * `local.json` with `primaryBranches` main and `feature/*`), plus an author clone that commits
 * and pushes to any branch without touching the main worktree (which belongs to the pool).
 */
export async function createOrchestratorProject(input: {
    prefix: string;
    localJson?: Record<string, unknown>;
    projectJson?: Record<string, unknown>;
}) {
    const project = await createExecutorProject({
        prefix: input.prefix,
        localJson: { primaryBranches: ['main', 'feature/*'], ...input.localJson },
        ...(input.projectJson ? { projectJson: input.projectJson } : {}),
    });
    const authorDir = await fs.mkdtemp(path.join(os.tmpdir(), `${input.prefix}author-`));
    execGit(`clone -q "${project.remoteDir}" .`, authorDir);
    execGit('config user.email "author@example.com"', authorDir);
    execGit('config user.name "Author"', authorDir);
    const dueQueue = openDueQueue({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });

    const remoteHas = (branch: string) => execGit(`ls-remote --heads origin "refs/heads/${branch}"`, authorDir).trim() !== '';

    /**
     * Commits `files` (null deletes) on `branch` and pushes it; a new branch starts from `from`
     * (default main). `force: true` restarts the branch from `from` and force-pushes.
     */
    async function push(branch: string, files: Record<string, string | null>, options: { from?: string; force?: boolean } = {}): Promise<string> {
        execGit('fetch -q origin', authorDir);
        const base = options.force || !remoteHas(branch) ? `origin/${options.from ?? 'main'}` : `origin/${branch}`;
        execGit(`checkout -q -B "${branch}" ${base}`, authorDir);
        for (const [file, content] of Object.entries(files)) {
            const target = path.join(authorDir, file);
            if (content === null) {
                await fs.rm(target, { force: true, recursive: true });
            } else {
                await fs.mkdir(path.dirname(target), { recursive: true });
                await fs.writeFile(target, content);
            }
        }
        execGit('add -A', authorDir);
        execGit(`commit -q --allow-empty -m "${branch}: ${Object.keys(files).join(', ') || 'empty'}"`, authorDir);
        execGit(`push -q ${options.force ? '-f ' : ''}origin "${branch}"`, authorDir);
        return execGit('rev-parse HEAD', authorDir);
    }

    return {
        ...project,
        authorDir,
        dueQueue,
        push,
        group(id: string, config: GroupConfig, branch = config.discoveryBranch, ext: 'json' | 'yml' = 'json') {
            const text = ext === 'json' ? JSON.stringify(config, null, 2) : Object.entries(config).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
            return push(branch, { [`.lumpcode/groups/${id}.${ext}`]: text });
        },
        lump(name: string, configTs: string, branch = 'main') {
            return push(branch, { [`.lumpcode/lumps/${name}/config.ts`]: configTs });
        },
        remoteSha(branch: string): string {
            return execGit(`rev-parse "refs/heads/${branch}"`, project.remoteDir);
        },
        async localConfig() {
            const read = await readProjectLocalConfig({ localConfigFolderPath: project.localConfigFolderPath, projectJsonSource: 'originPrimary' });
            if (!read.success) throw new Error(read.data);
            return read.data;
        },
        dueItem(fields: Pick<DueItem, 'lumpName'> & Partial<DueItem>): DueItem {
            const dueAt = fields.dueAt ?? '2026-12-13T10:00:00.000Z';
            const groupId = fields.groupId ?? 'g';
            const cyclePosition = fields.cyclePosition ?? 0;
            return {
                version: 1,
                id: `cron-${groupId}-${dueAt.replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '')}-${cyclePosition}`,
                createdAt: new Date().toISOString(),
                trigger: 'cron',
                dueAt,
                groupId,
                cyclePosition,
                ...fields,
            };
        },
        /** Worktrees git knows, the main worktree included. */
        worktrees(): Array<{ path: string; branch?: string; head: string }> {
            const out = execGit('worktree list --porcelain', project.projectRoot);
            return out
                .split('\n\n')
                .filter(Boolean)
                .map((block) => {
                    const lines = block.split('\n');
                    const branch = lines.find((line) => line.startsWith('branch '))?.slice('branch refs/heads/'.length);
                    return { path: lines[0]!.slice('worktree '.length), head: lines.find((line) => line.startsWith('HEAD '))!.slice(5), ...(branch ? { branch } : {}) };
                });
        },
        async cleanup() {
            await fs.rm(authorDir, { recursive: true, force: true });
            await project.cleanup();
        },
    };
}

export type OrchestratorProject = Awaited<ReturnType<typeof createOrchestratorProject>>;
