import { describe, expect, it } from 'vitest';

import { resolveGrokArgs } from './resolveGrokArgs.js';

describe('resolveGrokArgs', () => {
    it('adds nothing when model and permissions are unset', () => {
        expect(resolveGrokArgs({ agentPermissions: {} })).toEqual([]);
    });

    it('maps model, sandbox and tool lists to grok flags', () => {
        expect(resolveGrokArgs({
            model: 'grok-4.7',
            agentPermissions: {
                sandbox: 'workspace-write',
                allowedTools: ['Read', 'Edit'],
                disallowedTools: ['Bash(git push *)', ''],
            },
        })).toEqual([
            '--model', 'grok-4.7',
            '--sandbox', 'workspace-write',
            '--allowedTools', 'Read',
            '--allowedTools', 'Edit',
            '--disallowedTools', 'Bash(git push *)',
        ]);
    });
});
