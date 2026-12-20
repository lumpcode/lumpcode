import { describe, expect, it } from 'vitest';

import { resolveAntigravityArgs } from './resolveAntigravityArgs.js';

const DEFAULT_SANDBOX_SETTINGS = JSON.stringify({
    toolPermission: 'proceed-in-sandbox',
    permissions: {
        deny: ['command(git commit)', 'command(git push)'],
    },
});

const DEFAULT_UNSANDBOXED_SETTINGS = JSON.stringify({
    permissions: {
        deny: ['command(git commit)', 'command(git push)'],
    },
});

describe('resolveAntigravityArgs', () => {
    it('defaults to --mode accept-edits --sandbox with proceed-in-sandbox and git deny rules', () => {
        expect(resolveAntigravityArgs({ agentPermissions: {} })).toEqual([
            '--mode', 'accept-edits',
            '--sandbox',
            '--settings', DEFAULT_SANDBOX_SETTINGS,
        ]);
    });

    it('appends --dangerously-skip-permissions independently when opted in', () => {
        expect(resolveAntigravityArgs({
            agentPermissions: { dangerouslySkipPermissions: true },
        })).toEqual([
            '--mode', 'accept-edits',
            '--sandbox',
            '--dangerously-skip-permissions',
            '--settings', DEFAULT_SANDBOX_SETTINGS,
        ]);
    });

    it('omits --sandbox and proceed-in-sandbox when sandbox is false', () => {
        expect(resolveAntigravityArgs({
            agentPermissions: { sandbox: false, mode: 'auto' },
        })).toEqual([
            '--mode', 'auto',
            '--settings', DEFAULT_UNSANDBOXED_SETTINGS,
        ]);
    });

    it('maps model and every Antigravity permission option to agy flags and deduplicated --settings', () => {
        expect(resolveAntigravityArgs({
            model: 'gemini-4-neon-high',
            agentPermissions: {
                mode: 'plan',
                sandbox: true,
                dangerouslySkipPermissions: true,
                agent: 'reviewer',
                disableSlashCommands: true,
                addDirs: ['/extra', '', '/docs'],
                allow: ['command(npm test)', 'command(npm test)', ''],
                deny: ['command(git push)', 'write_file(.env)'],
                ask: ['command(rm -rf)'],
            },
        })).toEqual([
            '--mode', 'plan',
            '--model', 'gemini-4-neon-high',
            '--sandbox',
            '--dangerously-skip-permissions',
            '--agent', 'reviewer',
            '--disable-slash-commands',
            '--add-dir', '/extra',
            '--add-dir', '/docs',
            '--settings', JSON.stringify({
                toolPermission: 'proceed-in-sandbox',
                permissions: {
                    allow: ['command(npm test)'],
                    deny: ['command(git commit)', 'command(git push)', 'write_file(.env)'],
                    ask: ['command(rm -rf)'],
                },
            }),
        ]);
    });
});
