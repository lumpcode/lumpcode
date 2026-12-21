import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { createSpyLogger } from '../../testing/createSpyLogger';
import { CLI_VERSION } from '../cliVersion';
import { resolveInstalledPresetsDir } from '../ensurePresetCommandsInstalled';
import { execGit } from '../execGit';
import { runInternalEntry, type SessionDeletionEntryInput } from '../internalEntry';
import { resetWorkspaceStrategyWarnings } from '../readProjectLocalConfig';
import type { SessionRecord } from '../sessionRegistry';
import { workerLogFilePath } from '../workerPaths';
import { loadSessionCommandModule, spawnSessionDeletion } from './main';

/** A command module whose deleteSession appends `{ version, sessionId, workspacePath }` to `deletedFile`. */
function moduleSource(input: { version: string; deletedFile: string }): string {
    return [
        `import { appendFileSync } from 'node:fs';`,
        `export const command = async () => ({ executable: process.execPath, args: ['-e', ''] });`,
        `export const deleteSession = async ({ sessionId, workspacePath }) => {`,
        `    appendFileSync(${JSON.stringify(input.deletedFile)}, JSON.stringify({ version: ${JSON.stringify(input.version)}, sessionId, workspacePath }) + '\\n');`,
        `};`,
        '',
    ].join('\n');
}

describe('loadSessionCommandModule and the session-deletion entry', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;
    let deletedFile: string;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'session-deletion-', localJson: { maxDiscoveryWorktrees: 2 } });
        deletedFile = path.join(project.globalConfigFolderPath, 'deleted.jsonl');
    });

    afterEach(async () => {
        resetWorkspaceStrategyWarnings();
        await project.cleanup();
    });

    function record(overrides: Partial<SessionRecord> & Pick<SessionRecord, 'sessionId' | 'command'>): SessionRecord {
        return {
            lump: 'lump',
            context: 'ctx',
            name: 'writer',
            loadable: true,
            cwd: '/workspace/a',
            baseBranch: 'main',
            discoveryBranch: 'main',
            lifespan: 'context',
            owner: { pid: 1, startId: 'x' },
            lastUsedAt: '2026-12-20T10:00:00.000Z',
            ...overrides,
        };
    }

    async function deletions(): Promise<Array<{ version: string; sessionId: string; workspacePath: string }>> {
        const raw = await fs.readFile(deletedFile, 'utf8').catch(() => '');
        return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    }

    function load(r: SessionRecord) {
        return loadSessionCommandModule({
            record: r,
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            logger: createSpyLogger(),
        });
    }

    /** Commits `.lumpcode/commands/<name>.ts` on `branch` (created from main when new) and pushes it. */
    async function commitProjectCommand(input: { branch: string; name: string; version: string }): Promise<void> {
        const exists = execGit('branch --list ' + input.branch, project.projectRoot).trim().length > 0;
        execGit(`switch -q ${exists ? '' : '-c '}${input.branch}`, project.projectRoot);
        const commandsDir = path.join(project.localConfigFolderPath, 'commands');
        await fs.mkdir(commandsDir, { recursive: true });
        await fs.writeFile(path.join(commandsDir, `${input.name}.ts`), moduleSource({ version: input.version, deletedFile }));
        execGit('add -A', project.projectRoot);
        execGit(`commit -q -m "command ${input.name} ${input.version}"`, project.projectRoot);
        execGit(`push -q origin ${input.branch}`, project.projectRoot);
        execGit('switch -q main', project.projectRoot);
    }

    it('loads a built-in preset from the installed presets of this CLI version', async () => {
        const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath: project.globalConfigFolderPath, version: CLI_VERSION });
        await fs.mkdir(presetsDir, { recursive: true });
        await fs.writeFile(path.join(presetsDir, 'alpha.js'), moduleSource({ version: 'preset', deletedFile }));

        const mod = await load(record({ sessionId: 's-1', command: 'alpha' }));
        await mod?.deleteSession?.({ sessionId: 's-1', workspacePath: '/workspace/a' });

        expect(await deletions()).toEqual([{ version: 'preset', sessionId: 's-1', workspacePath: '/workspace/a' }]);
    });

    it('loads a global command from ~/.lumpcode/commands/ before a preset of the same name', async () => {
        const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath: project.globalConfigFolderPath, version: CLI_VERSION });
        await fs.mkdir(presetsDir, { recursive: true });
        await fs.writeFile(path.join(presetsDir, 'beta.js'), moduleSource({ version: 'preset', deletedFile }));
        await fs.writeFile(path.join(project.globalConfigFolderPath, 'commands', 'beta.js'), moduleSource({ version: 'global', deletedFile }));

        const mod = await load(record({ sessionId: 's-2', command: 'beta' }));
        await mod?.deleteSession?.({ sessionId: 's-2', workspacePath: '/workspace/a' });

        expect((await deletions()).map((d) => d.version)).toEqual(['global']);
    });

    it('gives undefined for an inline command (loadable: false) and for a command found nowhere', async () => {
        expect(await load(record({ sessionId: 's-3', command: 'inlineFn', loadable: false }))).toBeUndefined();
        expect(await load(record({ sessionId: 's-4', command: 'nowhere' }))).toBeUndefined();
    });

    it('the session-deletion entry deletes each record with the project command of its discovery branch, then exits 0', async () => {
        await commitProjectCommand({ branch: 'main', name: 'gamma', version: 'main' });
        await commitProjectCommand({ branch: 'feature', name: 'gamma', version: 'feature' });

        const input: SessionDeletionEntryInput = {
            records: [
                record({ sessionId: 'on-feature', command: 'gamma', discoveryBranch: 'feature', cwd: '/workspace/f' }),
                record({ sessionId: 'on-feature-2', command: 'gamma', discoveryBranch: 'feature', cwd: '/workspace/g' }),
                record({ sessionId: 'on-main', command: 'gamma', discoveryBranch: 'main', cwd: '/workspace/m' }),
                record({ sessionId: 'missing', command: 'nowhere', discoveryBranch: 'feature' }),
            ],
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
        };
        const errors: string[] = [];
        const code = await new Promise<number>((resolve) => {
            void runInternalEntry({
                name: 'session-deletion',
                readInput: async () => JSON.stringify(input),
                exit: resolve,
                writeError: (text) => errors.push(text),
            });
        });

        expect(errors).toEqual([]);
        expect(code).toBe(0);
        expect(await deletions()).toEqual([
            { version: 'feature', sessionId: 'on-feature', workspacePath: '/workspace/f' },
            { version: 'feature', sessionId: 'on-feature-2', workspacePath: '/workspace/g' },
            { version: 'main', sessionId: 'on-main', workspacePath: '/workspace/m' },
        ]);
        const workerLog = await fs.readFile(workerLogFilePath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8');
        expect(workerLog).toContain('[session-deletion] WARN Session lump / ctx / writer (nowhere missing): agent data left');
        // The main worktree did not move: the feature branch was read in a discovery slot.
        expect(execGit('symbolic-ref --short HEAD', project.projectRoot)).toBe('main');
    });

    it('a discovery branch gone from origin still deletes with presets; only project commands leave their data', async () => {
        const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath: project.globalConfigFolderPath, version: CLI_VERSION });
        await fs.mkdir(presetsDir, { recursive: true });
        await fs.writeFile(path.join(presetsDir, 'delta.js'), moduleSource({ version: 'preset', deletedFile }));

        const code = await new Promise<number>((resolve) => {
            void runInternalEntry({
                name: 'session-deletion',
                readInput: async () => JSON.stringify({
                    records: [
                        record({ sessionId: 'merged-preset', command: 'delta', discoveryBranch: 'feature/merged' }),
                        record({ sessionId: 'merged-project', command: 'projectOnly', discoveryBranch: 'feature/merged' }),
                    ],
                    projectRoot: project.projectRoot,
                    globalConfigFolderPath: project.globalConfigFolderPath,
                    projectName: EXECUTOR_TEST_PROJECT,
                } satisfies SessionDeletionEntryInput),
                exit: resolve,
                writeError: () => undefined,
            });
        });

        expect(code).toBe(0);
        expect(await deletions()).toEqual([{ version: 'preset', sessionId: 'merged-preset', workspacePath: '/workspace/a' }]);
        const workerLog = await fs.readFile(workerLogFilePath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8');
        expect(workerLog).toContain('Session lump / ctx / writer (projectOnly merged-project): agent data left');
    });

    it('spawnSessionDeletion starts one detached child per discovery branch and returns at once', async () => {
        // A child imports a module once per path: two branches read in one slot must not share a process.
        const received = path.join(project.globalConfigFolderPath, 'received');
        await fs.mkdir(received, { recursive: true });
        const script = path.join(project.globalConfigFolderPath, 'fake-entry.cjs');
        await fs.writeFile(script, [
            `const fs = require('node:fs');`,
            `let raw = '';`,
            `process.stdin.on('data', (chunk) => { raw += chunk; });`,
            `process.stdin.on('end', () => {`,
            `    fs.writeFileSync(require('node:path').join(${JSON.stringify(received)}, process.pid + '.json'), JSON.stringify({ entry: process.env.LUMPCODE_INTERNAL_ENTRY, input: JSON.parse(raw) }));`,
            `});`,
        ].join('\n'));

        spawnSessionDeletion({
            records: [
                record({ sessionId: 'f1', command: 'gamma', discoveryBranch: 'feature' }),
                record({ sessionId: 'm1', command: 'gamma', discoveryBranch: 'main' }),
                record({ sessionId: 'f2', command: 'gamma', discoveryBranch: 'feature' }),
            ],
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            entryScript: script,
        });

        await vi.waitFor(async () => expect(await fs.readdir(received)).toHaveLength(2), { timeout: 10_000, interval: 50 });
        const children = await Promise.all((await fs.readdir(received)).map(async (file) =>
            JSON.parse(await fs.readFile(path.join(received, file), 'utf8')) as { entry: string; input: SessionDeletionEntryInput }));
        expect(children.every((child) => child.entry === 'session-deletion' && child.input.projectRoot === project.projectRoot)).toBe(true);
        expect(children.map((child) => child.input.records.map((r) => r.sessionId)).sort()).toEqual([['f1', 'f2'], ['m1']]);
    });
});
