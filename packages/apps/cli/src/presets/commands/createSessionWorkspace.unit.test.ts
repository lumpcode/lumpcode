import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as antigravity from './antigravity.js';
import * as codex from './codex.js';
import * as opencode from './opencode.js';

/** Fake agent CLI: writes the folder it runs in to `cwd` and prints a new session in every agent's format. */
const FAKE_AGENT = `#!/usr/bin/env node
require('node:fs').writeFileSync(require('node:path').join(process.env.FAKE_DIR, 'cwd'), process.cwd());
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'new-id', sessionID: 'new-id', conversation_id: 'new-id' }) + '\\n');
`;

let dir: string;

beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'create-session-')));
    await mkdir(join(dir, 'bin'));
    await mkdir(join(dir, 'workspace'));
    for (const name of ['codex', 'opencode', 'agy']) {
        await writeFile(join(dir, 'bin', name), FAKE_AGENT);
        await chmod(join(dir, 'bin', name), 0o755);
    }
    vi.stubEnv('PATH', `${join(dir, 'bin')}${delimiter}${process.env.PATH}`);
    vi.stubEnv('FAKE_DIR', dir);
});

afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
});

// These agents keep working in the folder their session was created in, whatever folder resumes it.
describe.each([
    { name: 'codex', mod: codex },
    { name: 'opencode', mod: opencode },
    { name: 'antigravity', mod: antigravity },
])('$name createSession', ({ mod }) => {
    it('creates the session in the workspace, not in the current folder', async () => {
        const workspacePath = join(dir, 'workspace');
        expect(await mod.createSession({ workspacePath })).toBe('new-id');
        expect(await readFile(join(dir, 'cwd'), 'utf8')).toBe(workspacePath);
    });
});
