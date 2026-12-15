import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { failure, success } from '../../utils';
import type { CodeBasePath, Failure, Logger, Success } from '../../types';

const execFileAsync = promisify(execFile);

async function gitLsFiles(cwd: string, args: string[]): Promise<string[]> {
    const { stdout } = await execFileAsync('git', ['ls-files', '-z', ...args], {
        cwd,
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
    });
    return stdout.split('\0').filter((entry) => entry.length > 0);
}

/**
 * The codebase file list of the tree at `cwd`, from git: tracked files plus untracked files
 * that no ignore rule matches (`git ls-files -co --exclude-standard`: every nested
 * `.gitignore`, `.git/info/exclude`, the global excludes file), minus tracked files deleted
 * from the tree, plus each parent directory as an `isDir` entry. It never walks the disk, so
 * `.git`, nested worktrees (`.lumpcode/worktrees/`, `.lumpcode/discovery/`) and other repos are
 * never entered: any worktree at the same sha lists the same paths. A nested repository git
 * reports as one `dir/` entry is listed as a directory and not entered.
 */
export async function getCodeBasePaths({
    cwd,
}: {
    cwd: string;
    logger?: Logger;
}): Promise<Success<CodeBasePath[]> | Failure<{ message: string }>> {
    let listed: string[];
    let deleted: Set<string>;
    try {
        [listed, deleted] = await Promise.all([
            gitLsFiles(cwd, ['-c', '-o', '--exclude-standard']),
            gitLsFiles(cwd, ['-d']).then((entries) => new Set(entries)),
        ]);
    } catch (error) {
        const stderr = (error as { stderr?: unknown }).stderr;
        return failure({
            message: `Failed to list files with git in ${cwd}: ${String(stderr || error).trim()}`,
        });
    }

    const files = new Set<string>();
    const dirs = new Set<string>();
    for (const entry of listed) {
        if (deleted.has(entry)) continue;
        const isNestedRepo = entry.endsWith('/');
        const filePath = isNestedRepo ? entry.slice(0, -1) : entry;
        if (isNestedRepo) dirs.add(filePath);
        else files.add(filePath);
        let slash = filePath.lastIndexOf('/');
        while (slash > 0) {
            const dir = filePath.slice(0, slash);
            if (dirs.has(dir)) break;
            dirs.add(dir);
            slash = dir.lastIndexOf('/');
        }
    }

    const paths: CodeBasePath[] = [
        ...[...dirs].map((dirPath) => ({ path: dirPath, isDir: true })),
        ...[...files].filter((filePath) => !dirs.has(filePath)).map((filePath) => ({ path: filePath, isDir: false })),
    ];
    paths.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return success(paths);
}
