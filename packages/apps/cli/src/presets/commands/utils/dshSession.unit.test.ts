import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { deleteDshSession, dshSessionExists, encodeSegment, projectKey, resolveDshHome } from './dshSession.js';

describe('dsh path encoding', () => {
    it('encodeSegment keeps safe units and escapes the rest, including ~ and dot segments', () => {
        expect(encodeSegment('session-1a_B.c')).toBe('session-1a_B.c');
        expect(encodeSegment('.')).toBe('~002E');
        expect(encodeSegment('..')).toBe('~002E~002E');
        expect(encodeSegment('a/b~c d')).toBe('a~002Fb~007Ec~0020d');
        expect(encodeSegment('é')).toBe('~00E9');
        expect(() => encodeSegment('')).toThrow();
    });

    it('projectKey collapses separators, escapes unsafe units and wraps the slug', () => {
        expect(projectKey('/home/me/repo')).toBe('--home-me-repo--');
        expect(projectKey('C:\\Users\\me\\repo')).toBe('--C-Users-me-repo--');
        expect(projectKey('/a//b/:c')).toBe('--a-b-c--');
        expect(projectKey('/work space/~x')).toBe('--work~0020space-~007Ex--');
        expect(projectKey('/')).toBe('--root--');
        expect(projectKey(`/${'a'.repeat(300)}`)).toBe(`--${'a'.repeat(251)}--`);
    });

    it('resolveDshHome reads DSH_HOME when non-blank, else ~/.dsh', () => {
        expect(resolveDshHome({})).toBe(join(homedir(), '.dsh'));
        expect(resolveDshHome({ DSH_HOME: '  ' })).toBe(join(homedir(), '.dsh'));
        expect(resolveDshHome({ DSH_HOME: '~/dsh-home' })).toBe(join(homedir(), 'dsh-home'));
        expect(resolveDshHome({ DSH_HOME: '/srv/dsh' })).toBe(resolve('/srv/dsh'));
    });
});

describe('dsh session storage', () => {
    let root: string;
    let env: { DSH_HOME: string };
    let workspace: string;
    let projectDir: string;

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'dsh-session-'));
        env = { DSH_HOME: join(root, 'home') };
        await mkdir(join(root, 'real-workspace'));
        workspace = join(root, 'workspace-link');
        await symlink(join(root, 'real-workspace'), workspace);
        projectDir = join(env.DSH_HOME, 'sessions', projectKey(await realpath(workspace)));
    });

    afterEach(async () => {
        await chmod(projectDir, 0o755).catch(() => undefined);
        await rm(root, { recursive: true, force: true });
    });

    async function writeSession(id: string, files: string[]) {
        const dir = join(projectDir, encodeSegment(id));
        await mkdir(dir, { recursive: true });
        for (const file of files) await writeFile(join(dir, file), '{}\n');
        return dir;
    }

    it.each(['session.jsonl', 'session.jsonl.zstd', 'session.v3.jsonl', 'session.v12.jsonl.zstd'])(
        'finds a session whose directory holds %s, through the realpath of the workspace',
        async (file) => {
            await writeSession('session-1', [file, 'session.lock']);
            expect(await dshSessionExists({ sessionId: 'session-1', workspacePath: workspace }, env)).toBe(true);
        },
    );

    it('finds an id that needs encoding', async () => {
        await writeSession('weird id/..', ['session.jsonl']);
        expect(await dshSessionExists({ sessionId: 'weird id/..', workspacePath: workspace }, env)).toBe(true);
    });

    it('is false for invalid input, missing workspace, missing dirs, lock-only and noncanonical logs', async () => {
        await writeSession('lock-only', ['session.lock']);
        await writeSession('noncanonical', ['session.v0.jsonl', 'session.v01.jsonl', 'session.jsonl.tmp', 'Session.jsonl']);
        const exists = (sessionId: unknown, workspacePath: unknown = workspace) =>
            dshSessionExists({ sessionId, workspacePath } as never, env);
        expect(await exists('')).toBe(false);
        expect(await exists(undefined)).toBe(false);
        expect(await exists(42)).toBe(false);
        expect(await exists('session-1', '')).toBe(false);
        expect(await exists('session-1', join(root, 'missing'))).toBe(false);
        expect(await exists('unknown')).toBe(false);
        expect(await exists('lock-only')).toBe(false);
        expect(await exists('noncanonical')).toBe(false);
        await rm(join(env.DSH_HOME), { recursive: true });
        expect(await exists('session-1')).toBe(false);
    });

    it('deletes only that session directory and resolves for unknown ids or a missing workspace', async () => {
        await writeSession('session-1', ['session.jsonl', 'session.lock']);
        await writeSession('session-2', ['session.jsonl']);
        await deleteDshSession({ sessionId: 'session-1', workspacePath: workspace }, env);
        expect(await readdir(projectDir)).toEqual(['session-2']);
        await expect(deleteDshSession({ sessionId: 'unknown', workspacePath: workspace }, env)).resolves.toBeUndefined();
        await expect(deleteDshSession({ sessionId: 'session-2', workspacePath: join(root, 'missing') }, env)).resolves.toBeUndefined();
        await expect(deleteDshSession({ sessionId: '', workspacePath: workspace }, env)).resolves.toBeUndefined();
        expect(await readdir(projectDir)).toEqual(['session-2']);
    });

    it('deletes the session of a removed workspace through the realpath of its closest existing parent', async () => {
        // A worktree under a symlinked parent, removed before the sweep or `session-delete` runs.
        await mkdir(join(root, 'real-parent', 'worktree'), { recursive: true });
        await symlink(join(root, 'real-parent'), join(root, 'parent-link'));
        const removed = join(root, 'parent-link', 'worktree');
        const dir = join(env.DSH_HOME, 'sessions', projectKey(await realpath(removed)), 'session-gone');
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'session.jsonl'), '{}\n');
        await writeSession('session-gone', ['session.jsonl']);
        await rm(join(root, 'real-parent', 'worktree'), { recursive: true });

        expect(await dshSessionExists({ sessionId: 'session-gone', workspacePath: removed }, env)).toBe(false);
        await deleteDshSession({ sessionId: 'session-gone', workspacePath: removed }, env);
        await expect(readdir(dir)).rejects.toThrow(/ENOENT/);
        expect(await readdir(projectDir)).toEqual(['session-gone']);
    });

    it.skipIf(process.getuid?.() === 0)('throws on other filesystem errors', async () => {
        await writeSession('session-1', ['session.jsonl']);
        await chmod(projectDir, 0o000);
        await expect(dshSessionExists({ sessionId: 'session-1', workspacePath: workspace }, env)).rejects.toThrow(/EACCES/);
        await expect(deleteDshSession({ sessionId: 'session-1', workspacePath: workspace }, env)).rejects.toThrow(/EACCES/);
    });
});
