import { existsSync, lstatSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { noopLogger } from '../noopLogger';
import { copyEnvFiles } from './main';

describe('copyEnvFiles', () => {
    let dirs: Awaited<ReturnType<typeof createTempTestDirs<{ prefix: string; global: false }>>>;
    let target: string;

    async function write(root: string, relative: string, content = relative) {
        await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await fs.writeFile(path.join(root, relative), content);
    }

    beforeEach(async () => {
        dirs = await createTempTestDirs({ prefix: 'copy-env-', global: false });
        const { projectRoot } = dirs;
        initBareRemoteAndCheckout({ projectRoot, remoteDir: dirs.remoteDir });
        await write(projectRoot, '.gitignore', ['.env', '.env.*', 'node_modules/', '.lumpcode/worktrees/', '.lumpcode/discovery/', ''].join('\n'));
        execGit('add .gitignore', projectRoot);
        execGit('commit -m ignores', projectRoot);
        // Main worktree files: ignored env files, and copies in places that must never be read.
        await write(projectRoot, '.env', 'root');
        await write(projectRoot, 'apps/web/.env', 'web');
        await write(projectRoot, '.env.local', 'local');
        await write(projectRoot, 'node_modules/pkg/.env', 'dep');
        await write(projectRoot, '.lumpcode/worktrees/lump/l/a/.env', 'other worktree');
        await write(projectRoot, '.lumpcode/discovery/1/.env', 'slot');
        target = path.join(projectRoot, '.lumpcode', 'worktrees', 'lump', 'l', 'target');
        execGit(`worktree add --detach ${target} HEAD`, projectRoot);
    });

    afterEach(async () => {
        await removeTempTestDirs(dirs);
    });

    it('copies **/.env from the main worktree, none from node_modules/, .lumpcode/worktrees/ or .lumpcode/discovery/', async () => {
        const copied = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['**/.env'] });

        expect(copied.success && copied.data).toEqual(['.env', 'apps/web/.env']);
        expect(readFileSync(path.join(target, '.env'), 'utf8')).toBe('root');
        expect(readFileSync(path.join(target, 'apps/web/.env'), 'utf8')).toBe('web');
        expect(existsSync(path.join(target, 'node_modules'))).toBe(false);
        expect(existsSync(path.join(target, '.lumpcode', 'discovery'))).toBe(false);
        expect(existsSync(path.join(target, '.lumpcode', 'worktrees'))).toBe(false);
    });

    it('copies a full path inside an ignored directory as written', async () => {
        const copied = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['node_modules/pkg/.env', '.env.*'] });

        expect(copied.success && copied.data).toEqual(['.env.local', 'node_modules/pkg/.env']);
        expect(readFileSync(path.join(target, 'node_modules/pkg/.env'), 'utf8')).toBe('dep');
    });

    it('matches brace alternatives and character sets', async () => {
        await write(dirs.projectRoot, '.env.dev', 'dev');
        await write(dirs.projectRoot, '.env.1', 'one');

        const braces = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['.env.{local,dev}'] });
        expect(braces.success && braces.data).toEqual(['.env.dev', '.env.local']);

        const set = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['.env.[0-9]'] });
        expect(set.success && set.data).toEqual(['.env.1']);
    });

    it('never overwrites a file tracked in the target (warning)', async () => {
        // Ignored and untracked in the main worktree, committed on the target's commit.
        await write(dirs.projectRoot, '.env.shared', 'main copy');
        await write(target, '.env.shared', 'committed');
        execGit('add -f .env.shared', target);
        execGit('commit -m shared-env', target);
        const warn = vi.fn();

        const copied = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['.env.shared'], logger: { ...noopLogger, warn } });

        expect(copied.success && copied.data).toEqual([]);
        expect(readFileSync(path.join(target, '.env.shared'), 'utf8')).toBe('committed');
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\.env\.shared is tracked/));
    });

    it('writes copies, not symlinks', async () => {
        await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: ['.env'] });
        expect(lstatSync(path.join(target, '.env')).isSymbolicLink()).toBe(false);
        await fs.writeFile(path.join(dirs.projectRoot, '.env'), 'changed');
        expect(readFileSync(path.join(target, '.env'), 'utf8')).toBe('root');
    });

    it('copies nothing for empty patterns', async () => {
        const copied = await copyEnvFiles({ sourceRoot: dirs.projectRoot, targetRoot: target, patterns: [] });
        expect(copied.success && copied.data).toEqual([]);
        expect(existsSync(path.join(target, '.env'))).toBe(false);
    });
});
