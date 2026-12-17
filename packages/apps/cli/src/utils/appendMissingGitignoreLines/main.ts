import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

import type { Failure, Success } from '@lumpcode/core';
import { failure, nodeErrnoCode, success } from '@lumpcode/core';

const execFileAsync = promisify(execFile);

/** A path the pattern matches, to ask git whether some ignore file already covers it. */
function samplePath(line: string): string {
    const withoutGlobstar = line.replace(/\*\*\//g, 'x/');
    return withoutGlobstar.endsWith('/') ? `${withoutGlobstar}x` : withoutGlobstar;
}

async function git(cwd: string, args: string[]): Promise<string | undefined> {
    try {
        const { stdout } = await execFileAsync('git', args, { cwd });
        return stdout.trim();
    } catch {
        return undefined;
    }
}

/** True when an ignore file (nested `.gitignore`, `info/exclude`, global) already ignores the line's paths. */
async function isIgnored(projectRoot: string, line: string): Promise<boolean> {
    return (await git(projectRoot, ['check-ignore', '-q', '--no-index', samplePath(line)])) !== undefined;
}

/** `info/exclude` of the repository when `projectRoot` is a linked worktree, else undefined. */
async function linkedWorktreeExcludePath(projectRoot: string): Promise<string | undefined> {
    const dirs = await git(projectRoot, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
    const [gitDir, commonDir] = dirs?.split('\n') ?? [];
    if (!gitDir || !commonDir || gitDir === commonDir) return undefined;
    return path.join(commonDir, 'info', 'exclude');
}

async function appendLines(filePath: string, lines: readonly string[]): Promise<Success<void> | Failure<string>> {
    const name = path.basename(filePath);
    let content = '';
    try {
        content = await fs.readFile(filePath, 'utf-8');
    } catch (error: unknown) {
        if (nodeErrnoCode(error) !== 'ENOENT') return failure(`Cannot read ${name}: ${String(error)}`);
    }
    const existingLines = new Set(content.split(/\r?\n/).map((line) => line.trim()));
    const missing = lines.filter((line) => !existingLines.has(line));
    if (missing.length === 0) return success(undefined);
    const prefix = content.length === 0 || content.endsWith('\n') ? '' : '\n';
    try {
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.appendFile(filePath, `${prefix}${missing.join('\n')}\n`, 'utf-8');
    } catch (error: unknown) {
        return failure(`Cannot update ${name}: ${String(error)}`);
    }
    return success(undefined);
}

/**
 * Makes git ignore `lines` (patterns relative to the repository root). A line some ignore file
 * already covers is skipped. The rest goes to the root `.gitignore`, except in a linked worktree
 * (an execution worktree or a discovery slot), where it goes to the repository's `info/exclude`
 * so that a run never changes a tracked file it would commit.
 */
export async function appendMissingGitignoreLines(input: {
    projectRoot: string;
    lines: readonly string[];
}): Promise<Success<void> | Failure<string>> {
    const missing: string[] = [];
    for (const line of input.lines) {
        if (!(await isIgnored(input.projectRoot, line))) missing.push(line);
    }
    if (missing.length === 0) return success(undefined);
    const excludePath = await linkedWorktreeExcludePath(input.projectRoot);
    return appendLines(excludePath ?? path.join(input.projectRoot, '.gitignore'), missing);
}
