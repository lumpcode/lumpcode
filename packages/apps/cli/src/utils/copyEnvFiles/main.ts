import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

function runGit(input: { cwd: string; args: string[]; stdin?: string }): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
        const child = execFile('git', input.args, { cwd: input.cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
            const code = error ? (typeof error.code === 'number' ? error.code : 128) : 0;
            resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        });
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(input.stdin ?? '');
    });
}

const GLOB_CHARS = /[*?[\]{}]/;

/**
 * Glob to regex: `**` crosses folders, `*` and `?` stay inside one, `[...]` (`[!...]` negated)
 * matches one character of a set, `{a,b}` one of its comma-separated alternatives (not nested);
 * the rest is literal.
 */
function globToRegExp(pattern: string): RegExp {
    let source = '';
    let braceDepth = 0;
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i]!;
        if (char === '*' && pattern[i + 1] === '*') {
            const slash = pattern[i + 2] === '/';
            source += slash ? '(?:.*/)?' : '.*';
            i += slash ? 2 : 1;
        } else if (char === '*') {
            source += '[^/]*';
        } else if (char === '?') {
            source += '[^/]';
        } else if (char === '[' && pattern.indexOf(']', i + 2) !== -1) {
            const end = pattern.indexOf(']', i + 2);
            const body = pattern.slice(i + 1, end);
            const negated = body.startsWith('!') || body.startsWith('^');
            const set = (negated ? body.slice(1) : body).replace(/[\\\]^]/g, '\\$&');
            source += negated ? `[^/${set}]` : `[${set}]`;
            i = end;
        } else if (char === '{' && braceDepth === 0 && pattern.indexOf('}', i) !== -1) {
            source += '(?:';
            braceDepth = 1;
        } else if (char === ',' && braceDepth === 1) {
            source += '|';
        } else if (char === '}' && braceDepth === 1) {
            source += ')';
            braceDepth = 0;
        } else {
            source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${source}$`);
}

function lines(stdout: string): string[] {
    return stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

/**
 * Copies the main worktree's ignored files matching `patterns` (`envFiles`) into `targetRoot`.
 * Patterns are matched against `git ls-files -o -i --exclude-standard --directory` in
 * `sourceRoot`: a directory ignored as a whole (`node_modules/`, `.lumpcode/worktrees/`) is one
 * entry, never entered nor matched, so copies in other worktrees are never copied again; a file
 * inside one is copied only when a pattern is its full path. Only files ignored in the target
 * are written; a tracked one is never overwritten (warning). Copies, never symlinks. Returns
 * the copied paths, relative and `/`-separated.
 */
export async function copyEnvFiles(input: {
    sourceRoot: string;
    targetRoot: string;
    patterns: string[];
    logger?: Logger;
}): Promise<Success<string[]> | Failure<string>> {
    const { sourceRoot, targetRoot, patterns, logger } = input;
    if (patterns.length === 0) return success([]);

    const listed = await runGit({ cwd: sourceRoot, args: ['ls-files', '-o', '-i', '--exclude-standard', '--directory'] });
    if (listed.code !== 0) return failure(`envFiles: cannot list ignored files: ${listed.stderr.trim()}`);
    const entries = lines(listed.stdout);
    const ignoredDirs = entries.filter((entry) => entry.endsWith('/'));
    const ignoredFiles = entries.filter((entry) => !entry.endsWith('/'));

    const selected = new Set<string>();
    for (const pattern of patterns) {
        const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
        const regex = globToRegExp(normalized);
        for (const file of ignoredFiles) if (regex.test(file)) selected.add(file);
        if (!GLOB_CHARS.test(normalized) && ignoredDirs.some((dir) => normalized.startsWith(dir))) {
            const stat = await fs.stat(path.join(sourceRoot, normalized)).catch(() => undefined);
            if (stat?.isFile()) selected.add(normalized);
        }
    }
    if (selected.size === 0) return success([]);

    const candidates = [...selected].sort();
    const stdin = `${candidates.join('\n')}\n`;
    const ignoredInTarget = new Set(lines((await runGit({ cwd: targetRoot, args: ['check-ignore', '--stdin'], stdin })).stdout));
    const tracked = await runGit({ cwd: targetRoot, args: ['ls-files', '--', ...candidates] });
    const trackedInTarget = new Set(lines(tracked.stdout));

    const copied: string[] = [];
    for (const relative of candidates) {
        if (trackedInTarget.has(relative)) {
            logger?.warn(`envFiles: ${relative} is tracked in the target worktree; not overwritten`);
            continue;
        }
        if (!ignoredInTarget.has(relative)) {
            logger?.warn(`envFiles: ${relative} is not ignored in the target worktree; not copied`);
            continue;
        }
        const target = path.join(targetRoot, relative);
        try {
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.rm(target, { force: true });
            await fs.copyFile(path.join(sourceRoot, relative), target);
            copied.push(relative);
        } catch (error) {
            return failure(`envFiles: cannot copy ${relative}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (copied.length > 0) logger?.verbose(`envFiles copied: ${copied.join(', ')}`);
    return success(copied);
}

/**
 * After the execution worktree switched to the base branch: removes every copied env file the
 * base branch does not ignore, so that `git add .` never commits it (5c, "only files ignored in
 * the target branch"). Returns the removed paths.
 */
export async function removeEnvFilesNotIgnored(input: {
    targetRoot: string;
    files: readonly string[];
    logger?: Logger;
}): Promise<Success<string[]> | Failure<string>> {
    if (input.files.length === 0) return success([]);
    const stdin = `${input.files.join('\n')}\n`;
    const ignored = new Set(lines((await runGit({ cwd: input.targetRoot, args: ['check-ignore', '--stdin'], stdin })).stdout));
    const removed: string[] = [];
    for (const relative of input.files) {
        if (ignored.has(relative)) continue;
        try {
            await fs.rm(path.join(input.targetRoot, relative), { force: true });
        } catch (error) {
            return failure(`envFiles: cannot remove ${relative}: ${error instanceof Error ? error.message : String(error)}`);
        }
        removed.push(relative);
        input.logger?.warn(`envFiles: ${relative} is not ignored in the base branch; removed before the workflow`);
    }
    return success(removed);
}
