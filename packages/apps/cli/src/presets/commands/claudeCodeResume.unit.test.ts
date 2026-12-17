import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as claudeCode from './claude-code.js';

const input = (sessionId: string) => ({
    prompt: 'do the work',
    sessionId,
    options: {},
    context: { name: 'c' },
    lumpVariables: {},
    projectRoot: '/project',
    workspacePath: '/workspace',
});

/** The flag the preset gives with the session id: `--session-id` creates a session, `--resume` continues it. */
async function sessionFlag(sessionId: string): Promise<string | undefined> {
    const descriptor = (await claudeCode.command(input(sessionId) as never)) as { args: string[] };
    return descriptor.args[descriptor.args.indexOf(sessionId) - 1];
}

describe('claude-code preset: one session across prompts', () => {
    let configDir: string;

    beforeEach(async () => {
        configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await rm(configDir, { recursive: true, force: true });
    });

    it('creates the session on its first prompt', async () => {
        expect(await sessionFlag('5b6a2f0e-1111-4c2d-9e3f-000000000001')).toBe('--session-id');
    });

    it('resumes it once Claude Code holds it, in whichever project folder', async () => {
        const id = '5b6a2f0e-1111-4c2d-9e3f-000000000002';
        await mkdir(join(configDir, 'projects', '-home-me-repo-worktree'), { recursive: true });
        await writeFile(join(configDir, 'projects', '-home-me-repo-worktree', `${id}.jsonl`), '{}\n');
        expect(await sessionFlag(id)).toBe('--resume');
        // Another session of the same project is still created.
        expect(await sessionFlag('5b6a2f0e-1111-4c2d-9e3f-000000000003')).toBe('--session-id');
    });

    it('creates it when the Claude Code config folder does not exist yet', async () => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', join(configDir, 'missing'));
        expect(await sessionFlag('5b6a2f0e-1111-4c2d-9e3f-000000000004')).toBe('--session-id');
    });
});
