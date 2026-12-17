import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getCodeBasePaths } from './main';

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function write(root: string, relativePath: string, content = 'x'): Promise<void> {
    const filePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
}

async function listPaths(cwd: string): Promise<string[]> {
    const result = await getCodeBasePaths({ cwd });
    if (!result.success) throw new Error(result.data.message);
    return result.data.map((entry) => `${entry.path}${entry.isDir ? '/' : ''}`);
}

describe('getCodeBasePaths', () => {
    let root: string;
    let repo: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'code-base-paths-'));
        repo = path.join(root, 'repo');
        await fs.mkdir(repo);
        git(repo, 'init', '-q', '-b', 'main');
        git(repo, 'config', 'user.email', 't@example.com');
        git(repo, 'config', 'user.name', 't');
        git(repo, 'config', 'commit.gpgsign', 'false');
        await write(repo, '.gitignore', 'node_modules/\n*.log\n');
        await write(repo, '.lumpcode/.gitignore', '/worktrees/\n/discovery/\nlocal.json\n');
        await write(repo, '.lumpcode/project.json', '{}');
        await write(repo, 'src/index.ts');
        await write(repo, 'src/deep/nested/file.ts');
        git(repo, 'add', '-A');
        git(repo, 'commit', '-q', '-m', 'init');
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    it('lists tracked files and untracked files that are not ignored, with their directories', async () => {
        await write(repo, 'src/untracked.ts');
        const paths = await listPaths(repo);
        expect(paths).toEqual([
            '.gitignore',
            '.lumpcode/',
            '.lumpcode/.gitignore',
            '.lumpcode/project.json',
            'src/',
            'src/deep/',
            'src/deep/nested/',
            'src/deep/nested/file.ts',
            'src/index.ts',
            'src/untracked.ts',
        ]);
    });

    it('honors nested .gitignore files, .git/info/exclude and never enters .git', async () => {
        await write(repo, 'node_modules/pkg/index.js');
        await write(repo, 'debug.log');
        await write(repo, '.lumpcode/local.json', '{}');
        await write(repo, 'scratch/notes.md');
        await fs.appendFile(path.join(repo, '.git', 'info', 'exclude'), 'scratch/\n');
        const paths = await listPaths(repo);
        expect(paths.some((p) => p.startsWith('node_modules'))).toBe(false);
        expect(paths).not.toContain('debug.log');
        expect(paths).not.toContain('.lumpcode/local.json');
        expect(paths.some((p) => p.startsWith('scratch'))).toBe(false);
        expect(paths.some((p) => p === '.git/' || p.startsWith('.git/'))).toBe(false);
    });

    it('drops tracked files deleted from the tree', async () => {
        await fs.rm(path.join(repo, 'src', 'index.ts'));
        expect(await listPaths(repo)).not.toContain('src/index.ts');
    });

    it('never enters nested linked worktrees or discovery slots', async () => {
        git(repo, 'worktree', 'add', '-q', '--detach', path.join(repo, '.lumpcode', 'worktrees', 'lump', 'demo', 'a'));
        git(repo, 'worktree', 'add', '-q', '--detach', path.join(repo, '.lumpcode', 'discovery', '1'));
        const paths = await listPaths(repo);
        expect(paths.some((p) => p.startsWith('.lumpcode/worktrees'))).toBe(false);
        expect(paths.some((p) => p.startsWith('.lumpcode/discovery'))).toBe(false);
    });

    it('lists a nested repository that no rule ignores as one directory, never its files', async () => {
        const nested = path.join(repo, 'vendor', 'other');
        await fs.mkdir(nested, { recursive: true });
        git(nested, 'init', '-q');
        await write(nested, 'inner.ts');
        const paths = await listPaths(repo);
        expect(paths).toContain('vendor/other/');
        expect(paths).not.toContain('vendor/other/inner.ts');
    });

    it('gives the same list from the main worktree and from a linked worktree at the same sha', async () => {
        await write(repo, '.lumpcode/local.json', '{}');
        git(repo, 'worktree', 'add', '-q', '--detach', path.join(repo, '.lumpcode', 'worktrees', 'lump', 'demo', 'a'));
        const slot = path.join(repo, '.lumpcode', 'discovery', '1');
        git(repo, 'worktree', 'add', '-q', '--detach', slot);
        // Execution worktrees inside the slot do not change its list either.
        await write(slot, '.lumpcode/worktrees/lump/demo/b/stray.ts');
        expect(await listPaths(slot)).toEqual(await listPaths(repo));
    });

    it('is a Failure outside a git repository', async () => {
        const plain = path.join(root, 'plain');
        await fs.mkdir(plain);
        const result = await getCodeBasePaths({ cwd: plain });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.data.message).toMatch(/git/);
    });

    it('is a Failure for a missing directory', async () => {
        const result = await getCodeBasePaths({ cwd: path.join(root, 'missing') });
        expect(result.success).toBe(false);
    });
});
