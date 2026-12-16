import * as path from 'node:path';
import { describe, it, expect } from 'vitest';

import { branchWorkspacePath } from './main';
import { LUMP_BRANCH_PREFIX } from '../../consts';

describe('branchWorkspacePath', () => {
    it('dedicated: the execution worktree under .lumpcode/worktrees', () => {
        const executionWorkspacePath = '/repo/copy';
        const branchName = `${LUMP_BRANCH_PREFIX}my-lump/ctx`;
        expect(
            branchWorkspacePath({
                executionWorkspacePath,
                branchName,
                mode: 'dedicated',
            }),
        ).toBe(path.join(executionWorkspacePath, '.lumpcode', 'worktrees', ...branchName.split('/')));
    });

    it('shared mode stays on the checkout', () => {
        const executionWorkspacePath = '/repo/copy';
        expect(
            branchWorkspacePath({
                executionWorkspacePath,
                branchName: 'feature/shared-in-place-run',
                mode: 'shared',
            }),
        ).toBe(path.resolve(executionWorkspacePath));
    });
});
