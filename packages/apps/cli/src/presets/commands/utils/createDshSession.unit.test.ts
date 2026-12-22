import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDshSession } from './createDshSession.js';

/** Fake `dsh` first on PATH: logs its argv and cwd, then prints FAKE_STDOUT and exits with FAKE_EXIT. */
const FAKE_DSH = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(process.env.FAKE_DIR, 'call.json'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.stdout.write(process.env.FAKE_STDOUT || '');
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
process.exit(Number(process.env.FAKE_EXIT || 0));
`;

let dir: string;

async function setup(env: { stdout?: string; stderr?: string; exit?: number }) {
    dir = await mkdtemp(join(tmpdir(), 'fake-dsh-'));
    const bin = join(dir, 'bin');
    await mkdir(bin);
    await mkdir(join(dir, 'workspace'));
    await writeFile(join(bin, 'dsh'), FAKE_DSH);
    await chmod(join(bin, 'dsh'), 0o755);
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    vi.stubEnv('FAKE_DIR', dir);
    vi.stubEnv('FAKE_STDOUT', env.stdout ?? '');
    vi.stubEnv('FAKE_STDERR', env.stderr ?? '');
    vi.stubEnv('FAKE_EXIT', String(env.exit ?? 0));
    return join(dir, 'workspace');
}

afterEach(async () => {
    vi.unstubAllEnvs();
    if (dir) await rm(dir, { recursive: true, force: true });
});

const SESSION_LINE = '{"type":"session","sessionId":"session-xyz","cwd":"/w"}\n';

describe('createDshSession', () => {
    it('runs the headless bootstrap in the workspace and returns the session id', async () => {
        const workspacePath = await setup({ stdout: `${SESSION_LINE}{"type":"text","text":"OK"}\n` });
        expect(await createDshSession({ workspacePath })).toBe('session-xyz');
        const call = JSON.parse(await readFile(join(dir, 'call.json'), 'utf8'));
        expect(call).toEqual({
            args: ['headless', '--json', '--', 'Respond with OK only.'],
            cwd: await realpath(workspacePath),
        });
    });

    it('returns the id from a failed run that still opened a session', async () => {
        const workspacePath = await setup({ stdout: SESSION_LINE, stderr: 'dsh: provider failed', exit: 1 });
        expect(await createDshSession({ workspacePath })).toBe('session-xyz');
    });

    it('throws when no session id is returned', async () => {
        const workspacePath = await setup({ stdout: '{"type":"text","text":"OK"}\n' });
        await expect(createDshSession({ workspacePath })).rejects.toThrow('Failed to create DSH session: no session id returned');
    });

    it('throws when dsh fails without a session', async () => {
        const workspacePath = await setup({ stderr: 'dsh: not configured', exit: 2 });
        await expect(createDshSession({ workspacePath })).rejects.toThrow(/^Failed to create DSH session: .*not configured/s);
    });
});
