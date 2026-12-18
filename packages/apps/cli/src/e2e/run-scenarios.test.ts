import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { lumpWorktreePath } from '../utils/getLumpWorktreePath';
import { createLumpWorkBranch } from '../testing';
import {
    createE2eLoopLumpConfigJs,
    e2eMarkerPath,
    e2ePathAgentPromptReceivedPath,
    expectCliOk,
    expectRunContextNames,
    expectRunFailedTooManyOpenBranches,
    e2eCliInvocation,
    subprocessEnv,
    listRemoteLumpBranches,
    git,
    expectLumpMarkerCommit,
    expectMarkerOnRemote,
    e2eWorktreeCwdProbePath,
    e2ePathIncludesWorktreeSegment,
    lumpBranchName,
    markerPathInRepo,
    remoteHasBranch,
    remoteHasMarkerFile,
    remoteBranchFileContent,
    runE2eCli,
    seedFinishedContextOnMain,
    sharedModeCopyPath,
    useE2eProjects,
} from './harness';

/** Dedicated `run` leaves no execution worktree and no local `lump/` branch behind. */
async function expectNoExecutionLeftovers(projectRoot: string, lumpName: string): Promise<void> {
    const worktrees = git('worktree list --porcelain', projectRoot)
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => line.slice('worktree '.length));
    expect(worktrees.filter((wt) => wt.includes(`/.lumpcode/worktrees/lump/${lumpName}/`))).toEqual([]);
    expect(git("for-each-ref '--format=%(refname:short)' refs/heads/lump", projectRoot)).toBe('');
}

function executionQueueDone(homeDir: string, projectName: string): Promise<Array<{ id: string; contextNames: string[]; result?: { status: string } }>> {
    const dir = path.join(homeDir, '.lumpcode', 'workers', projectName, 'queues', 'execution', 'done');
    return fs.readdir(dir).then(
        (names) => Promise.all(names.filter((n) => n.endsWith('.json')).map(async (n) => JSON.parse(await fs.readFile(path.join(dir, n), 'utf8')))),
        () => [],
    );
}

describe('E2E run scenarios', () => {
    const { createProject } = useE2eProjects();

    it('RUN-S1 run-single-context-checkout', async () => {
        const lumpName = 'myLump';
        const ctx = 'README';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(true);
        expectLumpMarkerCommit({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        // No worker: run planned and executed alone; the main worktree (slot 0) stays on its branch.
        await expectNoExecutionLeftovers(project.projectRoot, lumpName);
        expect(git('rev-parse --abbrev-ref HEAD', project.projectRoot)).toBe('main');
        // run writes no due item, and its LumpExecution ends in done/.
        await expect(fs.access(path.join(project.homeDir, '.lumpcode', 'workers', project.projectName, 'queues', 'due'))).rejects.toThrow();
        await expect(fs.access(path.join(project.homeDir, '.lumpcode', 'workers', project.projectName, 'queues', 'discovery'))).rejects.toThrow();
        const done = await executionQueueDone(project.homeDir, project.projectName);
        expect(done.map((item) => [item.contextNames, item.result?.status])).toEqual([[[ctx], 'pushed']]);
    });

    it('RUN-S2 run-resumable-skip', async () => {
        const lumpName = 'myLump';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'first');
        const second = await runE2eCli({ project, args: ['run', lumpName, '--json'] });
        expectCliOk(second, 'second');
        expectRunContextNames(second, []);
    });

    // agent-config: unskip in the impl stage (inline source uses the lump's agent).
    it.skip('RUN-S3 a dedicated run executes in its execution worktree, with a config.js command module', async () => {
        const lumpName = 'wtLump';
        const ctx = 'README';
        const commandModule = 'e2e-agent-wtLump';
        const project = await createProject({
                lumps: [{
                    name: lumpName,
                    e2eCommandModule: commandModule,
                    e2eMockWriteWorkspaceCwd: true,
                    configJs: `export default {
  baseBranch: 'main',
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: '${commandModule}' },
  workflow: async ({ context, agent }) => {
    await agent.prompt('E2E ' + context.variables.NAME);
  },
  numberOfContextsPerBranch: 1,
};`,
                }],
            });
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        const branch = lumpBranchName(lumpName, ctx);
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch })).toBe(true);
        const branchWorkspaceCwd = remoteBranchFileContent({
            remoteDir: project.remoteDir,
            branch,
            filePath: e2eWorktreeCwdProbePath(lumpName),
        });
        expect(e2ePathIncludesWorktreeSegment(branchWorkspaceCwd)).toBe(true);
        const wt = lumpWorktreePath({ executionWorkspacePath: project.projectRoot, branchName: branch });
        await expect(fs.access(wt)).rejects.toThrow();
        await expectNoExecutionLeftovers(project.projectRoot, lumpName);
        expect(git('rev-parse --abbrev-ref HEAD', project.projectRoot)).toBe('main');
    });

    it('RUN-S4 shared-mode-run (in-place-workspace)', async () => {
        const lumpName = 'myLump';
        const ctx = 'README';
        const project = await createProject({ localJson: { mode: 'shared' }, lumps: [{ name: lumpName }] });
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        const copy = sharedModeCopyPath(project.globalConfigFolderPath, project.projectName);
        await expect(fs.access(copy)).rejects.toThrow();
        await expect(fs.access(e2eMarkerPath(project.projectRoot, lumpName, ctx))).resolves.toBeUndefined();
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(false);
        expect(remoteHasMarkerFile({
            remoteDir: project.remoteDir,
            branch: lumpBranchName(lumpName, ctx),
            markerPath: markerPathInRepo(lumpName, ctx),
        })).toBe(false);
        expect(git('rev-parse --abbrev-ref HEAD', project.projectRoot)).toBe('main');
        expect(git('log -1 --pretty=%s', project.projectRoot)).not.toMatch(/^LUMP:/);
    });

    it('RUN-S6 recursive-prompt-loop-three-failures-then-success', async () => {
        const lumpName = 'loopLump';
        const ctx = 'loopCtx';
        const project = await createProject({
            lumps: [{
                name: lumpName,
                configJs: createE2eLoopLumpConfigJs({ lumpName, contextName: ctx }),
            }],
        });
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(true);
        expectLumpMarkerCommit({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        const markerContent = remoteBranchFileContent({
            remoteDir: project.remoteDir,
            branch: lumpBranchName(lumpName, ctx),
            filePath: markerPathInRepo(lumpName, ctx),
        });
        expect(markerContent).toBe('attempts:4');
    });

    // agent-config: unskip in the impl stage (inline source uses the lump's agent).
    it.skip('RUN-S7 cross-lump-depends-on-context', async () => {
        const depLumpName = 'depLump';
        const consumerLumpName = 'consumerLump';
        const ctx = 'README';
        const project = await createProject({
            lumps: [
                { name: depLumpName },
                {
                    name: consumerLumpName,
                    e2eCommandModule: `e2e-agent-${consumerLumpName}`,
                    configJs: `export default {
  baseBranch: 'main',
  contexts: [{ name: 'README', variables: { NAME: 'README.md' }, options: { dependsOnContexts: ['${depLumpName}/${ctx}'] } }],
  agent: { command: 'e2e-agent-${consumerLumpName}' },
  workflow: async ({ context, agent }) => {
    await agent.prompt('E2E ' + context.variables.NAME);
  },
  numberOfContextsPerBranch: 1,
};`,
                },
            ],
        });

        const blocked = await runE2eCli({ project, args: ['run', consumerLumpName, '--json'] });
        expectCliOk(blocked, 'blocked run');
        expectRunContextNames(blocked, []);

        seedFinishedContextOnMain({ projectRoot: project.projectRoot, lumpName: depLumpName, contextName: ctx });

        const run = await runE2eCli({ project, args: ['run', consumerLumpName, '--json'] });
        expectCliOk(run, 'run after dependency finished');
        expectRunContextNames(run, [ctx]);
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(consumerLumpName, ctx) })).toBe(true);
        expectLumpMarkerCommit({ remoteDir: project.remoteDir, lumpName: consumerLumpName, contextName: ctx });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: consumerLumpName, contextName: ctx });
    });

    it('RUN-S5 maximum-open-branches reached is an error naming the cap and the open branches', async () => {
        const lumpName = 'myLump';
        const project = await createProject({
                lumps: [{ name: lumpName, maximumNumberOfConcurrentBranches: 1 }],
            });
        createLumpWorkBranch({ projectRoot: project.projectRoot, lumpName, contextName: 'seeded', message: 'seed' });
        const run = await runE2eCli({ project, args: ['run', lumpName, '--json'] });
        expectRunFailedTooManyOpenBranches(run, { maximumNumberOfConcurrentBranches: 1, openBranches: ['lump/myLump/seeded'] });
        expect(listRemoteLumpBranches(project.remoteDir, lumpName)).toEqual(['lump/myLump/seeded']);
        // Nothing was reserved: the cap is checked before enqueueClaimed.
        expect(await executionQueueDone(project.homeDir, project.projectName)).toEqual([]);
    });

    it('RUN-S10 two concurrent runs of the same lump never run the same context', async () => {
        const lumpName = 'myLump';
        const project = await createProject({
            lumps: [{ name: lumpName }],
            extraFiles: { 'OTHER.md': '# other\n' },
        });
        const [first, second] = await Promise.all([
            runE2eCli({ project, args: ['run', lumpName, '--json'], timeoutMs: 180_000 }),
            runE2eCli({ project, args: ['run', lumpName, '--json'], timeoutMs: 180_000 }),
        ]);
        expectCliOk(first, 'first run');
        expectCliOk(second, 'second run');
        const done = await executionQueueDone(project.homeDir, project.projectName);
        const ran = done.flatMap((item) => item.contextNames);
        expect(ran.sort()).toEqual(['OTHER', 'README']);
        expect(listRemoteLumpBranches(project.remoteDir, lumpName).sort()).toEqual(['lump/myLump/OTHER', 'lump/myLump/README']);
        await expectNoExecutionLeftovers(project.projectRoot, lumpName);
    });

    // A signal to a whole process group (kill(-pid)) does not exist on Windows.
    it.skipIf(process.platform === 'win32')('RUN-S11 Ctrl-C cancels the LumpExecution, removes its worktree and leaves its context toDo', async () => {
        const lumpName = 'slowLump';
        const ctx = 'README';
        const project = await createProject({
            lumps: [{
                name: lumpName,
                workflowSource: `async ({ shell }) => {
    await shell('sleep 60');
    return { message: 'slept' };
  }`,
            }],
        });
        // As a terminal's Ctrl-C: SIGINT to the run's whole process group (the bin launcher does not relay signals).
        const invocation = e2eCliInvocation();
        const child = spawn(invocation.executable, [...invocation.argsPrefix, 'run', lumpName, '--json'], {
            cwd: project.projectRoot,
            env: subprocessEnv(project.homeDir),
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: true,
        });
        let output = '';
        child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
        child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
        const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
        const worktree = path.join(project.projectRoot, '.lumpcode', 'worktrees', 'lump', lumpName, ctx);
        const runningDir = path.join(project.homeDir, '.lumpcode', 'workers', project.projectName, 'queues', 'execution', 'running');
        const deadline = Date.now() + 60_000;
        // Wait until the workflow's shell call is recorded in the running/ file.
        while (Date.now() < deadline) {
            const names = await fs.readdir(runningDir).catch(() => [] as string[]);
            const files = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => fs.readFile(path.join(runningDir, n), 'utf8').catch(() => '{}')));
            if (files.some((text) => (JSON.parse(text) as { leftovers?: { calls?: unknown[] } }).leftovers?.calls?.length)) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        process.kill(-child.pid!, 'SIGINT');
        const code = await exited;
        expect(code, output).not.toBe(0);
        // The bundle may outlive the launcher by its cleanup: wait for the done/ file.
        for (let i = 0; i < 100 && (await executionQueueDone(project.homeDir, project.projectName)).length === 0; i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await expect(fs.access(worktree)).rejects.toThrow();
        const done = await executionQueueDone(project.homeDir, project.projectName);
        expect(done.map((item) => item.result?.status)).toEqual(['cancelled']);
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(false);
        await expectNoExecutionLeftovers(project.projectRoot, lumpName);
    });

    it('RUN-S12 a lump config that throws at load fails the run with the branch discovery error', async () => {
        const lumpName = 'brokenLump';
        const project = await createProject({
            lumps: [{ name: lumpName, configTs: `throw new Error('config exploded at load');\nexport default {};\n` }],
        });
        const run = await runE2eCli({ project, args: ['run', lumpName, '--json'] });
        expect(run.code).not.toBe(0);
        expect(run.json.messages.join(' ')).toMatch(/config exploded at load/);
        expect(listRemoteLumpBranches(project.remoteDir, lumpName)).toEqual([]);
        expect(await executionQueueDone(project.homeDir, project.projectName)).toEqual([]);
    });

    it('RUN-S8 path-agent-on-path', async () => {
        const lumpName = 'pathAgentLump';
        const ctx = 'README';
        const project = await createProject({
            lumps: [{ name: lumpName, usePathAgent: true }],
        });
        expect(project.pathPrefix).toBeTruthy();
        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(true);
        expectLumpMarkerCommit({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
    });

    it('RUN-S9 path-agent-preserves-multiline-backtick-prompt', async () => {
        const lumpName = 'pathPromptLump';
        const ctx = 'README';
        // The workflow appends NAME; backticks/fences must reach the agent argv intact
        // (Windows: via npm-cmd-shim unwrap; POSIX: direct shebang spawn).
        const promptPrefix = [
            'Look at `README.md:1`',
            '',
            '```md',
            '# e2e',
            '```',
            'NAME=',
        ].join('\n');
        // The README context sets variable NAME to its file.
        const expectedPrompt = [
            'Look at `README.md:1`',
            '',
            '```md',
            '# e2e',
            '```',
            'NAME=README.md',
        ].join('\n');

        const project = await createProject({
            lumps: [{
                name: lumpName,
                usePathAgent: true,
                workflowSource: `async ({ context, agent }) => {
    await agent.prompt(${JSON.stringify(promptPrefix)} + context.variables.NAME);
  }`,
            }],
        });

        expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--json'] }), 'run');
        const branch = lumpBranchName(lumpName, ctx);
        expect(remoteHasBranch({ remoteDir: project.remoteDir, branch })).toBe(true);
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName, contextName: ctx });
        expect(
            remoteBranchFileContent({
                remoteDir: project.remoteDir,
                branch,
                filePath: e2ePathAgentPromptReceivedPath(lumpName),
            }),
        ).toBe(expectedPrompt);
    });
});
