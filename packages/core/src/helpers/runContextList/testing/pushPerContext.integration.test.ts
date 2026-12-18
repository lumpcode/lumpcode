import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Context, GitPushFn, WorkflowFn } from '../../../types';
import { failure, shellSingleQuote } from '../../../utils';
import { defaultGitPushFn } from '../../../usages/runLump/defaultInjectedFns';
import { runLump } from '../../../usages/runLump/main';

// push-per-context: unskip in the impl stage.
// A real repo and a bare remote under os.tmpdir(), core's default add+commit, push and discard.
describe('push per context (core default git functions)', () => {
    const three: Context[] = [
        { name: 'a', variables: {} },
        { name: 'b', variables: {} },
        { name: 'c', variables: {} },
    ];
    const branch = 'lump/test/a-b-c';
    let projectRoot: string;
    let remoteDir: string;
    let pushes: number;

    function git(args: string, cwd = projectRoot): string {
        return execSync(`git ${args}`, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
    }

    function remoteBranches(): string[] {
        return git("branch --format='%(refname:short)'", remoteDir).split('\n').filter(Boolean);
    }

    function remoteSubjects(): string[] {
        return git(`log --format=%s ${branch}`, remoteDir).split('\n');
    }

    const countingPush: GitPushFn = (input) => {
        pushes += 1;
        return defaultGitPushFn(input);
    };

    function run(workflow: WorkflowFn, extra: Record<string, unknown> = {}) {
        return runLump({
            projectRoot,
            baseBranch: 'main',
            contexts: three,
            numberOfContextsPerBranch: 3,
            branchFn: async () => branch,
            gitPushFn: countingPush,
            getKeepHistoryFilePathFn: () => undefined,
            setupWorkspaceFn: async () => ({
                command: `git switch -C ${shellSingleQuote(branch)}`,
                workspacePath: projectRoot,
            }),
            teardownWorkspaceFn: async () => '',
            workflow,
            ...extra,
        });
    }

    beforeEach(async () => {
        pushes = 0;
        projectRoot = await mkdtemp(join(tmpdir(), 'push-per-context-'));
        remoteDir = await mkdtemp(join(tmpdir(), 'push-per-context-remote-'));
        git('init --bare', remoteDir);
        git('init -b main');
        git('config user.email "test@test.com"');
        git('config user.name "Test"');
        await writeFile(join(projectRoot, '.gitignore'), 'ignored.txt\n');
        await writeFile(join(projectRoot, 'tracked.txt'), 'base\n');
        git('add . && git commit -m init');
        git(`remote add origin ${shellSingleQuote(remoteDir)}`);
        git('push -u origin main');
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
        await rm(remoteDir, { recursive: true, force: true });
    });

    it('discards b (push: false) and pushes a and c with their markers; the ignored file survives', async () => {
        const seenByC: Record<string, unknown> = {};

        const result = await run(async ({ context, workspacePath }) => {
            const file = (name: string) => join(workspacePath, name);
            if (context.name === 'b') {
                await writeFile(file('tracked.txt'), 'edited by b\n');
                await writeFile(file('untracked-b.txt'), 'b');
                await writeFile(file('ignored.txt'), 'built by b');
                return { push: false, message: 'not ready' };
            }
            if (context.name === 'c') {
                seenByC.tracked = await readFile(file('tracked.txt'), 'utf8');
                seenByC.untracked = existsSync(file('untracked-b.txt'));
                seenByC.ignored = existsSync(file('ignored.txt'));
            }
            await writeFile(file(`${context.name}.txt`), context.name);
            return { message: `wrote ${context.name}` };
        });

        expect(result.success, result.success ? '' : result.data.message).toBe(true);
        if (!result.success) return;
        expect(result.data.result.contextResults?.map((entry) => entry.outcome)).toEqual(['pushed', 'notPushed', 'pushed']);
        expect(seenByC).toEqual({ tracked: 'base\n', untracked: false, ignored: true });
        expect(pushes).toBe(1);
        expect(remoteSubjects()).toEqual(['LUMP:c', 'LUMP:a', 'init']);
        const files = git(`ls-tree -r --name-only ${branch}`, remoteDir).split('\n');
        expect(files).toEqual(expect.arrayContaining(['a.txt', 'c.txt']));
        expect(files).not.toContain('untracked-b.txt');
        expect(git(`show ${branch}:tracked.txt`, remoteDir)).toBe('base');
    });

    it('drops a commit b made itself: b\'s edits never reach the branch', async () => {
        const result = await run(async ({ context, workspacePath }) => {
            await writeFile(join(workspacePath, `${context.name}.txt`), context.name);
            if (context.name === 'b') {
                execSync('git add b.txt && git commit -m by-b', { cwd: workspacePath, stdio: 'pipe' });
                return { push: false };
            }
        });

        expect(result.success, result.success ? '' : result.data.message).toBe(true);
        expect(remoteSubjects()).toEqual(['LUMP:c', 'LUMP:a', 'init']);
        const files = git(`ls-tree -r --name-only ${branch}`, remoteDir).split('\n');
        expect(files).toEqual(expect.arrayContaining(['a.txt', 'c.txt']));
        expect(files).not.toContain('b.txt');
    });

    it('an abort while b returns push: false stops the branch: c never runs, a is not pushed', async () => {
        const controller = new AbortController();
        const ran: string[] = [];

        const result = await run(async ({ context, workspacePath }) => {
            ran.push(context.name);
            await writeFile(join(workspacePath, `${context.name}.txt`), context.name);
            if (context.name === 'b') {
                controller.abort();
                return { push: false };
            }
        }, { signal: controller.signal });

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data.reason).toBe('aborted');
        expect(ran).toEqual(['a', 'b']);
        expect(pushes).toBe(0);
        expect(remoteBranches()).toEqual(['main']);
    });

    it('pushes nothing and succeeds when every context returns push: false', async () => {
        const result = await run(async ({ context, workspacePath }) => {
            await writeFile(join(workspacePath, `${context.name}.txt`), context.name);
            return { push: false };
        });

        expect(result.success, result.success ? '' : result.data.message).toBe(true);
        if (!result.success) return;
        expect(result.data.result.contextResults?.map((entry) => entry.outcome)).toEqual(['notPushed', 'notPushed', 'notPushed']);
        expect(pushes).toBe(0);
        expect(remoteBranches()).toEqual(['main']);
        expect(git('log --format=%s')).toBe('init');
    });

    it('still stops the branch when b throws: c never runs, nothing is pushed', async () => {
        const ran: string[] = [];

        const result = await run(async ({ context }) => {
            ran.push(context.name);
            if (context.name === 'b') throw new Error('boom in b');
        });

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data.reason).toBe('workflowThrew');
        expect(ran).toEqual(['a', 'b']);
        expect(pushes).toBe(0);
        expect(remoteBranches()).toEqual(['main']);
    });

    it('stops the branch with gitDiscardFailed when the discard fails: c never runs, nothing is pushed', async () => {
        const ran: string[] = [];

        const result = await run(async ({ context }) => {
            ran.push(context.name);
            if (context.name === 'b') return { push: false };
        }, { gitDiscardFn: () => failure('x') });

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data.reason).toBe('gitDiscardFailed');
        expect(result.data.message).toContain('b');
        expect(ran).toEqual(['a', 'b']);
        expect(pushes).toBe(0);
        expect(remoteBranches()).toEqual(['main']);
    });
});
