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

/** The repository's `info/exclude`, shared by every worktree; undefined outside a git repository. */
async function repositoryExcludePath(projectRoot: string): Promise<string | undefined> {
  const commonDir = await git(projectRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return commonDir ? path.join(commonDir, 'info', 'exclude') : undefined;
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
 * Where missing ignore lines go. `gitignore`: the project's root `.gitignore`, a tracked file
 * (only `setup` and `lump-create`). `exclude`: the repository's `info/exclude`, for runtime paths
 * (run, lump-plan, the worker, transcripts, the transpile cache), which must never dirty a
 * tracked file: a dirty `.gitignore` blocks the next `git switch` to a branch whose copy differs.
 */
export type IgnoreFile = 'gitignore' | 'exclude';

/** Makes git ignore `lines` (patterns relative to the repository root); a line some ignore file already covers is skipped. */
export async function appendMissingGitignoreLines(input: {
  projectRoot: string;
  lines: readonly string[];
  into: IgnoreFile;
}): Promise<Success<void> | Failure<string>> {
  const missing: string[] = [];
  for (const line of input.lines) {
    if (!(await isIgnored(input.projectRoot, line))) missing.push(line);
  }
  if (missing.length === 0) return success(undefined);
  if (input.into === 'gitignore') return appendLines(path.join(input.projectRoot, '.gitignore'), missing);
  const excludePath = await repositoryExcludePath(input.projectRoot);
  return excludePath ? appendLines(excludePath, missing) : success(undefined);
}
