import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { JsonObject, LumpVariables, WorkflowFn } from 'lumpcode';
import { mustSucceed, requireArtifact, retryUntilGreen } from 'lumpcode';

export type PendingReport = {
    branch: string;
    content: string;
};

export type LoadPendingReportsFn = (input: {
    workspacePath: string;
    lumpName: string;
    notePath: string;
}) => Promise<PendingReport[]>;

function runGit(cwd: string, args: string[], timeoutMs = 30_000): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            'git',
            args,
            { cwd, maxBuffer: 4 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
            (error, stdout) => {
                resolve(error ? undefined : String(stdout));
            },
        );
    });
}

/**
 * Fetches open `origin/lump/<lumpName>/*` branches (best-effort) and reads each branch's report
 * file so the next run avoids duplicating work already pending review.
 */
export async function readOpenBranchReports(input: {
    workspacePath: string;
    lumpName: string;
    notePath: string;
}): Promise<PendingReport[]> {
    const { workspacePath, lumpName, notePath } = input;
    const listed = await runGit(workspacePath, ['ls-remote', '--heads', 'origin', `lump/${lumpName}/*`]);
    if (!listed) return [];

    const branches = listed
        .split('\n')
        .map((line) => line.trim().split(/\s+/)[1])
        .filter((ref): ref is string => ref !== undefined && ref.startsWith('refs/heads/'))
        .map((ref) => ref.slice('refs/heads/'.length))
        .sort();
    if (branches.length === 0) return [];

    const baseline = (await runGit(workspacePath, ['show', `HEAD:${notePath}`]))?.trim() ?? '';
    const reports: PendingReport[] = [];
    for (const branch of branches) {
        const fetched = await runGit(workspacePath, ['fetch', '--no-tags', '--depth=1', 'origin', branch]);
        if (fetched === undefined) continue;
        const shown = (await runGit(workspacePath, ['show', `FETCH_HEAD:${notePath}`]))?.trim();
        if (!shown || shown === baseline) continue;
        reports.push({ branch, content: shown });
    }
    return reports;
}

async function hasWorkingTreeChanges(workspacePath: string): Promise<boolean> {
    const status = await runGit(workspacePath, ['status', '--porcelain']);
    // When workspacePath is not a git repo (e.g. unit test temp dir), assume changes may exist.
    if (status === undefined) return true;
    return status.trim().length > 0;
}

export function reportWorkflow<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
>(input: {
    lumpName?: string;
    skill: string;
    path: string;
    task: string;
    extraReading?: string[];
    check?: string;
    maxAttempts?: number;
    allowNoChange?: boolean;
    loadPendingReports?: LoadPendingReportsFn;
}): WorkflowFn<V, RV> {
    const {
        lumpName,
        skill,
        path: notePath,
        task,
        extraReading,
        check,
        maxAttempts = 2,
        allowNoChange = false,
        loadPendingReports = readOpenBranchReports,
    } = input;

    return async ({ agent, shell, workspacePath, log }) => {
        const pendingReports = lumpName
            ? await loadPendingReports({ workspacePath, lumpName, notePath }).catch((error: unknown) => {
                log(`reportWorkflow: failed to read pending reports for ${lumpName}: ${String(error)}`);
                return [] as PendingReport[];
            })
            : [];

        const absNotePath = path.join(workspacePath, notePath);
        const previousNote = await readFile(absNotePath, 'utf8').catch(() => undefined);

        const session = await agent.session();
        mustSucceed(await session.prompt(skillPrompt({
            skill,
            path: notePath,
            task,
            extraReading,
            pendingReports,
            allowNoChange,
        })));

        if (allowNoChange && !(await hasWorkingTreeChanges(workspacePath))) {
            return {
                succeeded: true,
                push: false,
                message: 'No reproducible issue found; nothing to push.',
            };
        }

        const artifact = await requireArtifact({
            session,
            workspacePath,
            path: notePath,
        });
        if (!artifact.succeeded) {
            return { succeeded: false, message: `Missing ${notePath}.` };
        }

        if (previousNote !== undefined) {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const currentNote = await readFile(absNotePath, 'utf8').catch(() => undefined);
                if (currentNote !== previousNote) break;
                mustSucceed(await session.prompt(`Update ${notePath} with the report for this run's change.`));
            }
        }

        let succeeded = true;
        if (check !== undefined) {
            const result = await retryUntilGreen({
                session,
                shell,
                check,
                maxAttempts,
                fixPrompt(failed) {
                    return fixPromptText({ skill, output: failed.output });
                },
            });
            succeeded = result.succeeded;
        }

        return {
            succeeded,
            message: await noteMessage({ workspacePath, notePath }),
        };
    };
}

function skillPrompt(input: {
    skill: string;
    path: string;
    task: string;
    extraReading?: string[];
    pendingReports: PendingReport[];
    allowNoChange: boolean;
}): string {
    const lines = [`Follow @${input.skill}`];
    const reading = readingLine(input.extraReading);
    if (reading !== undefined) {
        lines.push(reading);
    }
    lines.push(`Write the report to @${input.path} and ${input.task}.`);
    if (input.allowNoChange) {
        lines.push(
            `If you cannot find a real, reproducible issue outside any pending reports below, leave the working tree clean (do not edit any files and do not write @${input.path}) and stop.`,
        );
    }
    if (input.pendingReports.length > 0) {
        lines.push(
            '',
            '## Pending review (do not duplicate)',
            '',
            'The following open branches are already pending review for this lump. Pick a different issue or target so you do not duplicate their work:',
        );
        for (const report of input.pendingReports) {
            lines.push('', `### ${report.branch}`, report.content);
        }
    }
    return lines.join('\n');
}

function readingLine(files: string[] | undefined): string | undefined {
    if (files === undefined || files.length === 0) {
        return undefined;
    }
    const refs = files.map((file) => `@${file}`);
    if (refs.length === 1) {
        return `Read ${refs[0]} before you edit.`;
    }
    const last = refs[refs.length - 1];
    const rest = refs.slice(0, -1);
    const joined = rest.length === 1 ? rest[0] : rest.join(', ');
    return `Read ${joined} and ${last} before you edit.`;
}

function fixPromptText(input: { skill: string; output: string }): string {
    const shown = input.output.length === 0 ? '(no output)' : input.output;
    return [
        `The verification step failed. Stay inside @${input.skill} and fix the failure without widening the change.`,
        '',
        'Verification output:',
        '',
        shown,
    ].join('\n');
}

async function noteMessage(input: { workspacePath: string; notePath: string }): Promise<string> {
    const { workspacePath, notePath } = input;
    try {
        const text = (await readFile(path.join(workspacePath, notePath), 'utf8')).trim();
        if (text.length > 0) {
            return text;
        }
    } catch {
        // A missing or unreadable report still uses the fallback line.
    }
    return `See \`${notePath}\`.`;
}
