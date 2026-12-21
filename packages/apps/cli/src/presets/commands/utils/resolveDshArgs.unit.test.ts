import { describe, expect, it } from 'vitest';

import { resolveDshArgs } from './resolveDshArgs.js';

const DEFAULTS = ['--permission-mode', 'workspace-write', '--approval-policy', 'never'];

describe('resolveDshArgs', () => {
    it('always passes the unattended defaults', () => {
        expect(resolveDshArgs({ agentPermissions: {} })).toEqual(DEFAULTS);
        expect(resolveDshArgs({})).toEqual(DEFAULTS);
    });

    it('overrides the permission mode, approval policy and adds directories in order', () => {
        expect(resolveDshArgs({
            agentPermissions: {
                permissionMode: 'my-custom-preset',
                approvalPolicy: 'ask',
                addDirs: ['/repo/.git', '/tmp/cache'],
            },
        })).toEqual([
            '--permission-mode', 'my-custom-preset',
            '--approval-policy', 'ask',
            '--add-dir', '/repo/.git',
            '--add-dir', '/tmp/cache',
        ]);
    });

    it('falls back to defaults for empty or non-string values and skips bad addDirs entries', () => {
        expect(resolveDshArgs({ agentPermissions: { permissionMode: '', approvalPolicy: 'always' } as never })).toEqual(DEFAULTS);
        expect(resolveDshArgs({ agentPermissions: { permissionMode: '  ' } })).toEqual(DEFAULTS);
        expect(resolveDshArgs({ agentPermissions: { permissionMode: 3, approvalPolicy: 1 } as never })).toEqual(DEFAULTS);
        expect(resolveDshArgs({ agentPermissions: { addDirs: ['', 4, '/a', null] } as never })).toEqual([...DEFAULTS, '--add-dir', '/a']);
        expect(resolveDshArgs({ agentPermissions: { addDirs: '/a' } as never })).toEqual(DEFAULTS);
    });
});
