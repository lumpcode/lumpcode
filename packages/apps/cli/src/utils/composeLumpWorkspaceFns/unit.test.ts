import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { SetupWorkspaceFn, TeardownWorkspaceFn } from '@lumpcode/core';

import type { PostSetupWorkspaceFnInput } from '../../types/PostSetupWorkspaceFnInput';
import { composeLumpWorkspaceFns } from './main';

const contextList = [{ name: 'ctx', variables: {} }];
const setupInput = {
    baseBranch: 'main',
    branchName: 'lump/foo/ctx',
    contextList,
};
const teardownInput = {
    ...setupInput,
    workspacePath: '/wk',
};

const extraHookFields = {
    executionWorkspacePath: '/wk',
    projectRoot: '/src',
    lumpVariables: { install: true },
};

function makeBuiltInSetup(result: Awaited<ReturnType<SetupWorkspaceFn>>): SetupWorkspaceFn {
    return async () => result;
}

function makeBuiltInTeardown(command: string, onCall?: () => void): TeardownWorkspaceFn {
    return async () => {
        onCall?.();
        return command;
    };
}

describe('composeLumpWorkspaceFns', () => {
    describe('setup', () => {
        it('returns built-in setup unchanged when no post hook is set', async () => {
            const builtIn = makeBuiltInSetup({
                command: "cd '/wk' && git switch -c 'lump/foo/ctx'",
                workspacePath: '/wk',
            });
            const { setupWorkspaceFn } = composeLumpWorkspaceFns({
                setupWorkspaceFn: builtIn,
                teardownWorkspaceFn: makeBuiltInTeardown(''),
                ...extraHookFields,
            });

            const out = await setupWorkspaceFn(setupInput);
            expect(out).toEqual(await builtIn(setupInput));
        });
    });

    describe('teardown', () => {
        it('invokes postTeardown before built-in teardown with the same bag', async () => {
            const order: string[] = [];
            const hookInputs: PostSetupWorkspaceFnInput[] = [];

            const { teardownWorkspaceFn } = composeLumpWorkspaceFns({
                setupWorkspaceFn: makeBuiltInSetup({ command: '', workspacePath: '/wk' }),
                teardownWorkspaceFn: async () => {
                    order.push('builtIn');
                    return "cd '/wk' && git switch 'main'";
                },
                postTeardownWorkspaceFn: async (input) => {
                    order.push('post');
                    hookInputs.push(input);
                },
                ...extraHookFields,
            });

            await teardownWorkspaceFn(teardownInput);

            expect(order).toEqual(['post', 'builtIn']);
            expect(hookInputs).toMatchObject([
                {
                    ...setupInput,
                    workspacePath: '/wk',
                    contextResults: [],
                    ...extraHookFields,
                },
            ]);
        });

        // workflow-once: unskip in the impl stage (workspaceStrategy leaves the bag).
        it.skip('gives postTeardown exactly the bag, with no workspaceStrategy', async () => {
            const hookInputs: PostSetupWorkspaceFnInput[] = [];
            const { teardownWorkspaceFn } = composeLumpWorkspaceFns({
                setupWorkspaceFn: makeBuiltInSetup({ command: '', workspacePath: '/wk' }),
                teardownWorkspaceFn: makeBuiltInTeardown(''),
                postTeardownWorkspaceFn: async (input) => {
                    hookInputs.push(input);
                },
                ...extraHookFields,
            });

            await teardownWorkspaceFn(teardownInput);

            expect(hookInputs).toEqual([{ ...setupInput, workspacePath: '/wk', contextResults: [], ...extraHookFields }]);
        });

        it('execs the user teardown command at workspacePath then returns the built-in command', async () => {
            const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'compose-post-td-'));
            try {
                const userCommand =
                    `node -e "require('fs').writeFileSync('marker.txt', 'ok')"`;
                let builtInCalled = false;
                const builtInCommand = "cd '/wk' && git switch 'main'";

                const { teardownWorkspaceFn } = composeLumpWorkspaceFns({
                    setupWorkspaceFn: makeBuiltInSetup({ command: '', workspacePath }),
                    teardownWorkspaceFn: makeBuiltInTeardown(builtInCommand, () => {
                        builtInCalled = true;
                    }),
                    postTeardownWorkspaceFn: async () => ({ command: userCommand }),
                    ...extraHookFields,
                });

                const cmd = await teardownWorkspaceFn({
                    ...teardownInput,
                    workspacePath,
                });

                expect(builtInCalled).toBe(true);
                expect(cmd).toBe(builtInCommand);
                await expect(fs.readFile(path.join(workspacePath, 'marker.txt'), 'utf-8')).resolves.toBe('ok');
            } finally {
                await fs.rm(workspacePath, { recursive: true, force: true });
            }
        });

        it('still runs built-in teardown when the user command fails, then throws', async () => {
            const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'compose-post-td-fail-'));
            try {
                let builtInCalled = false;

                const { teardownWorkspaceFn } = composeLumpWorkspaceFns({
                    setupWorkspaceFn: makeBuiltInSetup({ command: '', workspacePath }),
                    teardownWorkspaceFn: makeBuiltInTeardown('', () => {
                        builtInCalled = true;
                    }),
                    postTeardownWorkspaceFn: async () => ({
                        command: 'node -e "process.exit(1)"',
                    }),
                    ...extraHookFields,
                });

                await expect(
                    teardownWorkspaceFn({ ...teardownInput, workspacePath }),
                ).rejects.toThrow();
                expect(builtInCalled).toBe(true);
            } finally {
                await fs.rm(workspacePath, { recursive: true, force: true });
            }
        });

        it('does not exec a whitespace user command and still returns built-in teardown', async () => {
            let builtInCalled = false;
            const builtInCommand = "cd '/wk' && git switch 'main'";

            const { teardownWorkspaceFn } = composeLumpWorkspaceFns({
                setupWorkspaceFn: makeBuiltInSetup({ command: '', workspacePath: '/wk' }),
                teardownWorkspaceFn: makeBuiltInTeardown(builtInCommand, () => {
                    builtInCalled = true;
                }),
                postTeardownWorkspaceFn: async () => ({ command: '   ' }),
                ...extraHookFields,
            });

            const cmd = await teardownWorkspaceFn(teardownInput);
            expect(builtInCalled).toBe(true);
            expect(cmd).toBe(builtInCommand);
        });
    });
});
