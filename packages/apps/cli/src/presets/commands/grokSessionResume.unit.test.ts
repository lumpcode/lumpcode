import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as grok from './grok.js';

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
    const descriptor = (await grok.command(input(sessionId) as never)) as { args: string[] };
    return descriptor.args[descriptor.args.indexOf(sessionId) - 1];
}

describe('grok preset: one session across prompts', () => {
    let grokHome: string;

    beforeEach(async () => {
        grokHome = await mkdtemp(join(tmpdir(), 'grok-home-'));
        vi.stubEnv('GROK_HOME', grokHome);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await rm(grokHome, { recursive: true, force: true });
    });

    it('creates the session on its first prompt', async () => {
        expect(await sessionFlag('7c1e2f0e-2222-4c2d-9e3f-000000000001')).toBe('--session-id');
    });

    it('resumes a session Grok keeps under agent-host/sessions', async () => {
        const id = '7c1e2f0e-2222-4c2d-9e3f-000000000002';
        await mkdir(join(grokHome, 'agent-host', 'sessions', id), { recursive: true });
        expect(await sessionFlag(id)).toBe('--resume');
    });

    it('resumes a session Grok keeps under sessions/<encoded cwd>, in whichever cwd folder', async () => {
        const id = '7c1e2f0e-2222-4c2d-9e3f-000000000003';
        await mkdir(join(grokHome, 'sessions', '%2Fhome%2Fme%2Frepo'), { recursive: true });
        await mkdir(join(grokHome, 'sessions', '%2Fhome%2Fme%2Fworktree', id), { recursive: true });
        expect(await sessionFlag(id)).toBe('--resume');
        // Another session of the same cwd is still created.
        expect(await sessionFlag('7c1e2f0e-2222-4c2d-9e3f-000000000004')).toBe('--session-id');
    });

    it('looks only under GROK_HOME when it is set', async () => {
        const id = '7c1e2f0e-2222-4c2d-9e3f-000000000005';
        const other = join(grokHome, 'other');
        await mkdir(join(grokHome, 'agent-host', 'sessions', id), { recursive: true });
        vi.stubEnv('GROK_HOME', other);
        expect(await sessionFlag(id)).toBe('--session-id');
        await mkdir(join(other, 'agent-host', 'sessions', id), { recursive: true });
        expect(await sessionFlag(id)).toBe('--resume');
    });

    it('creates it when the Grok home does not exist yet', async () => {
        vi.stubEnv('GROK_HOME', join(grokHome, 'missing'));
        expect(await sessionFlag('7c1e2f0e-2222-4c2d-9e3f-000000000006')).toBe('--session-id');
    });
});
