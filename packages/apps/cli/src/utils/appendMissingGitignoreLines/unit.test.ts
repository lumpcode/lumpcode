import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execGit } from '../execGit';
import { appendMissingGitignoreLines } from './main';

describe('appendMissingGitignoreLines', () => {
    it('creates or appends only missing trimmed lines', async () => {
        const projectRoot = await mkdtemp(join(tmpdir(), 'gitignore-'));
        expect((await appendMissingGitignoreLines({ projectRoot, lines: ['.lumpcode/.cache/'] })).success).toBe(true);
        expect(await readFile(join(projectRoot, '.gitignore'), 'utf-8')).toBe('.lumpcode/.cache/\n');
        await writeFile(join(projectRoot, '.gitignore'), 'existing\n', 'utf-8');
        expect((await appendMissingGitignoreLines({ projectRoot, lines: ['existing', '.lumpcode/local.json'] })).success).toBe(true);
        expect(await readFile(join(projectRoot, '.gitignore'), 'utf-8')).toBe('existing\n.lumpcode/local.json\n');
    });

    async function repoWithCommit(): Promise<string> {
        const projectRoot = await mkdtemp(join(tmpdir(), 'gitignore-repo-'));
        execGit('init -q', projectRoot);
        execGit('config user.email t@t.t', projectRoot);
        execGit('config user.name T', projectRoot);
        await mkdir(join(projectRoot, '.lumpcode'));
        await writeFile(join(projectRoot, '.lumpcode', '.gitignore'), '/.cache/\n**/transcripts/\n', 'utf-8');
        execGit('add -A', projectRoot);
        execGit('commit -q -m init', projectRoot);
        return projectRoot;
    }

    it('leaves .gitignore alone when a nested ignore file already covers the line', async () => {
        const projectRoot = await repoWithCommit();
        const result = await appendMissingGitignoreLines({
            projectRoot,
            lines: ['.lumpcode/.cache/', '.lumpcode/**/transcripts/'],
        });
        expect(result.success).toBe(true);
        expect(execGit('status --porcelain', projectRoot)).toBe('');
    });

    it('in a linked worktree, writes a missing line to info/exclude and changes no tracked file', async () => {
        const projectRoot = await repoWithCommit();
        const worktree = join(await mkdtemp(join(tmpdir(), 'gitignore-wt-')), 'wt');
        execGit(`worktree add -q --detach ${worktree}`, projectRoot);
        const result = await appendMissingGitignoreLines({ projectRoot: worktree, lines: ['.lumpcode/.types/'] });
        expect(result.success).toBe(true);
        expect(execGit('status --porcelain --ignored=no', worktree)).toBe('');
        expect(await readFile(join(projectRoot, '.git', 'info', 'exclude'), 'utf-8')).toContain('.lumpcode/.types/\n');
        expect(execGit('check-ignore --no-index .lumpcode/.types/x', worktree)).toBe('.lumpcode/.types/x');
    });
});
