import { describe, expect, it } from 'vitest';

import { resolveAntigravityArgs } from './resolveAntigravityArgs.js';

const DEFAULT_SETTINGS = JSON.stringify({
    permissions: {
        deny: ['command(git commit)', 'command(git push)'],
    },
});

describe('resolveAntigravityArgs', () => {
    it('defaults to --dangerously-skip-permissions and denies git commit/push via --settings when unset', () => {
        expect(resolveAntigravityArgs({ agentPermissions: {} })).toEqual([
            '--dangerously-skip-permissions',
            '--settings', DEFAULT_SETTINGS,
        ]);
    });

    it('omits --dangerously-skip-permissions when explicitly set to false', () => {
        expect(resolveAntigravityArgs({
            agentPermissions: { dangerouslySkipPermissions: false, mode: 'auto' },
        })).toEqual([
            '--mode', 'auto',
            '--settings', DEFAULT_SETTINGS,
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
                permissions: {
                    allow: ['command(npm test)'],
                    deny: ['command(git commit)', 'command(git push)', 'write_file(.env)'],
                    ask: ['command(rm -rf)'],
                },
            }),
        ]);
    });
});
