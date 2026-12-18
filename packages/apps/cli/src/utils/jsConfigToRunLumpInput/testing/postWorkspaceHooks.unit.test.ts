import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
    assertFailure,
    assertSuccess,
    resolveJsConf,
} from './testHelpers';

const branchWorktree = (root: string) => path.join(path.resolve(root), '.lumpcode', 'worktrees', 'lump', 'foo', 'ctx');

const setupCall = {
    baseBranch: 'main',
    branchName: 'lump/foo/ctx',
    contextList: [{ name: 'ctx', variables: {} }],
};

describe('jsConfigToRunLumpInput post workspace hooks', () => {
    it('fails when postTeardownWorkspaceFn and postTeardownWorkspaceCommand are both set', async () => {
        const result = await resolveJsConf({
            postTeardownWorkspaceFn: async () => ({ command: 'true' }),
            postTeardownWorkspaceCommand: 'true',
        });
        assertFailure(
            result,
            'postTeardownWorkspaceFn and postTeardownWorkspaceCommand are mutually exclusive',
        );
    });

    for (const skipPostWorkspaceHooks of [false, true]) {
        it(`${skipPostWorkspaceHooks ? 'skips' : 'composes'} postTeardownWorkspaceFn with skipPostWorkspaceHooks ${skipPostWorkspaceHooks}`, async () => {
            const hookCalls: string[] = [];
            const data = assertSuccess(
                await resolveJsConf(
                    { postTeardownWorkspaceFn: async ({ branchName }) => { hookCalls.push(branchName); } },
                    { executionWorkspacePath: '/wkspace', skipPostWorkspaceHooks },
                ),
            );

            await data.teardownWorkspaceFn!({ ...setupCall, workspacePath: branchWorktree('/wkspace'), contextResults: [] });
            expect(hookCalls).toEqual(skipPostWorkspaceHooks ? [] : ['lump/foo/ctx']);
        });
    }
});
