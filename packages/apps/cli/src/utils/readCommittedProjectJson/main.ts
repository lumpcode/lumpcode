import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { failure, type Failure, success, type Success } from '@lumpcode/core';

import type { ProjectJsonConfig } from '../../types/ProjectJsonConfig';
import { formatZodIssues, projectJsonConfigSchema } from '../projectLocalConfigSchema';

const execFileAsync = promisify(execFile);

/**
 * `.lumpcode/project.json` as committed on `origin/<primaryBranch>` (`git show`), so whatever
 * branch the main worktree (discovery worktree slot 0) holds never changes the committed config
 * a worker process reads (decision 5).
 */
export async function readCommittedProjectJson(input: {
    projectRoot: string;
    primaryBranch: string;
}): Promise<Success<ProjectJsonConfig> | Failure<string>> {
    const spec = `refs/remotes/origin/${input.primaryBranch}:.lumpcode/project.json`;
    let raw: string;
    try {
        raw = (await execFileAsync('git', ['show', spec], { cwd: input.projectRoot, maxBuffer: 16 * 1024 * 1024 })).stdout;
    } catch (error) {
        const stderr = String((error as { stderr?: unknown }).stderr ?? error).trim();
        return failure(`Cannot read .lumpcode/project.json at origin/${input.primaryBranch}: ${stderr}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        return failure(`Invalid JSON in .lumpcode/project.json at origin/${input.primaryBranch}: ${String(error)}`);
    }
    const validated = projectJsonConfigSchema.safeParse(parsed);
    if (!validated.success) {
        return failure(`Invalid .lumpcode/project.json at origin/${input.primaryBranch}: ${formatZodIssues(validated.error)}`);
    }
    return success(validated.data);
}
