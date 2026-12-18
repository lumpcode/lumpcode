import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import type { PostSetupWorkspaceFnInput } from '@lumpcode/cli-utils';
import * as core from '@lumpcode/core';
import { failure, success, type ContextResult, type ContextResultOutcome } from '@lumpcode/core';

import { openPrPostTeardown } from './main';

vi.mock('@lumpcode/core', async () => {
    const actual = await vi.importActual<typeof core>('@lumpcode/core');
    return {
        ...actual,
        execBinary: vi.fn(),
    };
});

const execBinaryMock = vi.mocked(core.execBinary);

function hookInput(overrides: Partial<PostSetupWorkspaceFnInput> = {}): PostSetupWorkspaceFnInput {
    return {
        baseBranch: 'dev',
        branchName: 'lump/backlog/foo',
        contextList: [{ name: 'foo', variables: {} }],
        contextResults: [],
        workspacePath: '/tmp/ws',
        executionWorkspacePath: '/tmp/exec',
        projectRoot: '/tmp/project',
        lumpVariables: {},
        ...overrides,
    };
}

function execOk(stdout: string) {
    return success({ stdout, stderr: '' });
}

function execFail(message: string) {
    return failure({
        message,
        binaryPath: 'gh',
        args: [],
        reason: 'exit' as const,
    });
}

describe('openPrPostTeardown', () => {
    beforeEach(() => {
        execBinaryMock.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('skips when branchName is empty', async () => {
        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({ branchName: '' }));
        expect(execBinaryMock).not.toHaveBeenCalled();
    });

    it('skips when branchName equals baseBranch', async () => {
        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({ branchName: 'dev', baseBranch: 'dev' }));
        expect(execBinaryMock).not.toHaveBeenCalled();
    });

    it('skips when the work branch is not on origin', async () => {
        execBinaryMock.mockResolvedValue(execOk(''));
        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput());
        expect(execBinaryMock).toHaveBeenCalledTimes(1);
        expect(execBinaryMock).toHaveBeenCalledWith({
            binaryPath: 'git',
            args: ['ls-remote', '--heads', 'origin', 'lump/backlog/foo'],
            cwd: '/tmp/ws',
        });
    });

    it('skips when ls-remote fails', async () => {
        execBinaryMock.mockResolvedValue(execFail('ls-remote failed'));
        const hook = openPrPostTeardown({ provider: 'github' });
        await expect(hook(hookInput())).resolves.toBeUndefined();
        expect(execBinaryMock).toHaveBeenCalledTimes(1);
    });

    it('skips create when a GitHub PR already exists', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
            .mockResolvedValueOnce(execOk('[{"number":12}]'));

        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput());

        expect(execBinaryMock).toHaveBeenCalledTimes(2);
        expect(execBinaryMock).toHaveBeenNthCalledWith(2, {
            binaryPath: 'gh',
            args: ['pr', 'list', '--head', 'lump/backlog/foo', '--base', 'dev', '--json', 'number'],
            cwd: '/tmp/ws',
        });
    });

    it('creates a GitHub PR against resolved baseBranch', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
            .mockResolvedValueOnce(execOk('[]'))
            .mockResolvedValueOnce(execOk('https://github.com/org/repo/pull/1\n'));

        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({
            baseBranch: 'feature/foo',
            contextList: [
                { name: 'foo_req', variables: {} },
                { name: 'foo', variables: {} },
            ],
        }));

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: [
                'pr',
                'create',
                '--base',
                'feature/foo',
                '--head',
                'lump/backlog/foo',
                '--title',
                'LUMP: backlog - foo_req, foo',
                '--body',
                'LUMP contexts: foo_req, foo',
            ],
            cwd: '/tmp/ws',
        });
    });

    it('uses custom title and body resolvers', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
            .mockResolvedValueOnce(execOk('[]'))
            .mockResolvedValueOnce(execOk(''));

        const hook = openPrPostTeardown({
            provider: 'github',
            title: ({ branchName }) => `PR ${branchName}`,
            body: ({ baseBranch }) => `into ${baseBranch}`,
        });
        await hook(hookInput());

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: [
                'pr',
                'create',
                '--base',
                'dev',
                '--head',
                'lump/backlog/foo',
                '--title',
                'PR lump/backlog/foo',
                '--body',
                'into dev',
            ],
            cwd: '/tmp/ws',
        });
    });

    it('uses an explicit lumpName over the branch prefix', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
            .mockResolvedValueOnce(execOk('[]'))
            .mockResolvedValueOnce(execOk(''));

        const hook = openPrPostTeardown({ provider: 'github', lumpName: 'customLump' });
        await hook(hookInput());

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: expect.arrayContaining(['--title', 'LUMP: customLump - foo']),
            cwd: '/tmp/ws',
        });
    });

    it('does not throw when gh pr create fails', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
            .mockResolvedValueOnce(execOk('[]'))
            .mockResolvedValueOnce(execFail('gh failed'));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const hook = openPrPostTeardown({ provider: 'github' });
        await expect(hook(hookInput())).resolves.toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('gh pr create failed: gh failed'),
        );

        errorSpy.mockRestore();
    });

    it('does not open a PR for shared in-place branch make-my-new-lump', async () => {
        const hook = openPrPostTeardown({ provider: 'github' });
        await expect(
            hook(hookInput({ branchName: 'make-my-new-lump' })),
        ).resolves.toBeUndefined();
        expect(execBinaryMock).not.toHaveBeenCalled();
    });

    it('does not open a PR for shared in-place branch dev', async () => {
        const hook = openPrPostTeardown({ provider: 'github' });
        await expect(
            hook(hookInput({ branchName: 'dev', baseBranch: 'main' })),
        ).resolves.toBeUndefined();
        expect(execBinaryMock).not.toHaveBeenCalled();
    });

    it('opens a PR for a dedicated lump/myLump/button branch', async () => {
        execBinaryMock
            .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/myLump/button\n'))
            .mockResolvedValueOnce(execOk('[]'))
            .mockResolvedValueOnce(execOk('https://github.com/org/repo/pull/1\n'));

        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({
            branchName: 'lump/myLump/button',
            contextList: [{ name: 'button', variables: {} }],
        }));

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: [
                'pr',
                'create',
                '--base',
                'dev',
                '--head',
                'lump/myLump/button',
                '--title',
                'LUMP: myLump - button',
                '--body',
                'LUMP contexts: button',
            ],
            cwd: '/tmp/ws',
        });
    });
});

describe('openPrPostTeardown context results', () => {
    beforeEach(() => {
        execBinaryMock.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('opens a draft when a pushed context did not succeed, even with no message', async () => {
        primeCreate();
        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({
            contextList: [{ name: 'alpha', variables: {} }],
            contextResults: [
                contextResult({ name: 'alpha', outcome: 'pushed', succeeded: false }),
            ],
        }));

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: prCreateArgs({
                title: 'LUMP: backlog - alpha',
                body: 'LUMP contexts: alpha',
                draft: true,
            }),
            cwd: '/tmp/ws',
        });
    });

    it('does not draft when draftOnFailure is false', async () => {
        primeCreate();
        const hook = openPrPostTeardown({ provider: 'github', draftOnFailure: false });
        await hook(hookInput({
            contextList: [{ name: 'alpha', variables: {} }],
            contextResults: [
                contextResult({
                    name: 'alpha',
                    outcome: 'pushed',
                    succeeded: false,
                    message: 'Still red.',
                }),
            ],
        }));

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: prCreateArgs({
                title: 'LUMP: backlog - alpha',
                body: '### alpha\nStill red.',
                draft: false,
            }),
            cwd: '/tmp/ws',
        });
    });

    it('passes contextResults to title and body overrides', async () => {
        primeCreate();
        const hook = openPrPostTeardown({
            provider: 'github',
            title: ({ contextResults }) => contextResults.map((entry) => entry.context.name).join('+'),
            body: ({ contextResults }) => String(contextResults.length),
        });
        await hook(hookInput({
            contextList: [{ name: 'alpha', variables: {} }],
            contextResults: [
                contextResult({ name: 'alpha', outcome: 'pushed', succeeded: false, message: 'red' }),
                contextResult({ name: 'beta', outcome: 'pushed', succeeded: true, message: 'green' }),
            ],
        }));

        expect(execBinaryMock).toHaveBeenNthCalledWith(3, {
            binaryPath: 'gh',
            args: prCreateArgs({
                title: 'alpha+beta',
                body: '2',
                draft: true,
            }),
            cwd: '/tmp/ws',
        });
    });
});

// push-per-context: unskip in the impl stage.
describe.skip('openPrPostTeardown push per context', () => {
    beforeEach(() => {
        execBinaryMock.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    /** Title, body and draft of the `gh pr create` call. */
    function createdPr(): { title: string; body: string; draft: boolean } {
        const args = execBinaryMock.mock.calls[2]?.[0].args ?? [];
        return {
            title: args[args.indexOf('--title') + 1]!,
            body: args[args.indexOf('--body') + 1]!,
            draft: args.includes('--draft'),
        };
    }

    async function open(contextResults: ContextResult[]) {
        primeCreate();
        const hook = openPrPostTeardown({ provider: 'github' });
        await hook(hookInput({
            contextList: contextResults.map((entry) => entry.context),
            contextResults,
        }));
        return createdPr();
    }

    it('lists every context\'s message, pushed or not, then the contexts not pushed; the title names the pushed ones', async () => {
        const pr = await open([
            contextResult({ name: 'a', outcome: 'pushed', succeeded: true, message: 'done' }),
            contextResult({ name: 'b', outcome: 'notPushed', succeeded: true, message: 'left out' }),
        ]);

        expect(pr).toEqual({
            title: 'LUMP: backlog - a',
            body: ['### a', 'done', '', '### b', 'left out', '', '### Not pushed (still toDo)', '- b'].join('\n'),
            draft: false,
        });
    });

    it('lists a notPushed context without a message only under the not pushed section', async () => {
        const pr = await open([
            contextResult({ name: 'a', outcome: 'pushed', succeeded: true, message: 'done' }),
            contextResult({ name: 'b', outcome: 'notPushed', succeeded: true }),
            contextResult({ name: 'c', outcome: 'pushed', succeeded: true }),
        ]);

        expect(pr.title).toBe('LUMP: backlog - a, c');
        expect(pr.body).toBe(['### a', 'done', '', '### Not pushed (still toDo)', '- b'].join('\n'));
    });

    it('adds no not pushed section when every context was pushed', async () => {
        const pr = await open([
            contextResult({ name: 'a', outcome: 'pushed', succeeded: true, message: 'done' }),
            contextResult({ name: 'b', outcome: 'pushed', succeeded: true, message: 'more' }),
        ]);

        expect(pr.body).toBe(['### a', 'done', '', '### b', 'more'].join('\n'));
    });

    it('keeps "LUMP contexts: <pushed names>" with no message and nothing notPushed', async () => {
        const pr = await open([
            contextResult({ name: 'alpha', outcome: 'pushed', succeeded: true }),
            contextResult({ name: 'beta', outcome: 'pushed', succeeded: true, message: '' }),
        ]);

        expect(pr).toEqual({ title: 'LUMP: backlog - alpha, beta', body: 'LUMP contexts: alpha, beta', draft: false });
    });

    it('drafts only for a pushed context that did not succeed, never for a notPushed one', async () => {
        const notDraft = await open([
            contextResult({ name: 'a', outcome: 'pushed', succeeded: true }),
            contextResult({ name: 'b', outcome: 'notPushed', succeeded: false, message: 'red' }),
        ]);
        expect(notDraft.draft).toBe(false);
        expect(notDraft.title).toBe('LUMP: backlog - a');

        execBinaryMock.mockReset();
        const draft = await open([
            contextResult({ name: 'a', outcome: 'pushed', succeeded: false }),
            contextResult({ name: 'b', outcome: 'notPushed', succeeded: true }),
        ]);
        expect(draft.draft).toBe(true);
    });
});

function contextResult({
    name,
    outcome,
    succeeded,
    message,
}: {
    name: string;
    outcome: ContextResultOutcome;
    succeeded: boolean;
    message?: string;
}): ContextResult {
    return {
        context: { name, variables: {} },
        outcome,
        result: {
            succeeded,
            push: outcome === 'pushed',
            ...(message === undefined ? {} : { message }),
        },
    };
}

function prCreateArgs({ title, body, draft }: { title: string; body: string; draft: boolean }): string[] {
    return [
        'pr',
        'create',
        ...(draft ? ['--draft'] : []),
        '--base',
        'dev',
        '--head',
        'lump/backlog/foo',
        '--title',
        title,
        '--body',
        body,
    ];
}

function primeCreate(): void {
    execBinaryMock
        .mockResolvedValueOnce(execOk('abc123\trefs/heads/lump/backlog/foo\n'))
        .mockResolvedValueOnce(execOk('[]'))
        .mockResolvedValueOnce(execOk('https://github.com/org/repo/pull/1\n'));
}
