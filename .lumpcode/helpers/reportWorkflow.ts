import { execFile } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import type { JsonObject, LumpVariables, WorkflowFn } from 'lumpcode';
import { mustSucceed, requireArtifact, retryUntilGreen } from 'lumpcode';

import { formatReportCommitMessage } from './commitMessages';

export type PendingPrReport = {
    number: number;
    branch: string;
    title: string;
    body: string;
};

export type LoadPendingPrReportsFn = (input: {
    workspacePath: string;
    lumpName: string;
}) => Promise<PendingPrReport[]>;

function runCommand(cwd: string, executable: string, args: string[], timeoutMs = 30_000): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            executable,
            args,
            { cwd, maxBuffer: 4 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
            (error, stdout) => {
                resolve(error ? undefined : String(stdout));
            },
        );
    });
}

type GhPrRow = {
    number?: unknown;
    headRefName?: unknown;
    title?: unknown;
    body?: unknown;
};

/**
 * Lists open PRs for `lump/<lumpName>/*` (best-effort via `gh pr list`) and returns their bodies
 * so the next run sees what is already pending review without committing report files to git.
 */
export async function readOpenPrReports(input: {
    workspacePath: string;
    lumpName: string;
}): Promise<PendingPrReport[]> {
    const { workspacePath, lumpName } = input;
    const prefix = `lump/${lumpName}/`;
    const output = await runCommand(workspacePath, 'gh', [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '100',
        '--json',
        'number,headRefName,title,body',
    ]);
    if (!output) return [];

    try {
        const parsed = JSON.parse(output) as unknown;
        if (!Array.isArray(parsed)) return [];
        const reports: PendingPrReport[] = [];
        for (const raw of parsed as GhPrRow[]) {
            if (
                typeof raw.number !== 'number'
                || typeof raw.headRefName !== 'string'
                || !raw.headRefName.startsWith(prefix)
            ) {
                continue;
            }
            reports.push({
                number: raw.number,
                branch: raw.headRefName,
                title: typeof raw.title === 'string' ? raw.title.trim() : '',
                body: typeof raw.body === 'string' ? raw.body.trim() : '',
            });
        }
        return reports.sort((a, b) => a.number - b.number);
    } catch {
        return [];
    }
}

async function hasWorkingTreeChanges(workspacePath: string): Promise<boolean> {
    const status = await runCommand(workspacePath, 'git', ['status', '--porcelain']);
    // When workspacePath is not a git repo (e.g. unit test temp dir), assume changes may exist.
    if (status === undefined) return true;
    return status.trim().length > 0;
}

export function scratchReportPath(lumpName: string): string {
    return `.lumpcode/.cache/${lumpName}-pr-report.md`;
}

export function reportWorkflow<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
>(input: {
    lumpName: string;
    skill: string;
    task: string;
    commitType?: string;
    extraReading?: string[];
    check?: string;
    maxAttempts?: number;
    allowNoChange?: boolean;
    /** Optional fresh second agent session run after edits (when the working tree has changes) and before checks. */
    reviewPrompt?: (input: { reportPath: string; skill: string }) => string;
    loadPendingReports?: LoadPendingPrReportsFn;
}): WorkflowFn<V, RV> {
    const {
        lumpName,
        skill,
        task,
        commitType,
        extraReading,
        check,
        maxAttempts = 2,
        allowNoChange = false,
        reviewPrompt,
        loadPendingReports = readOpenPrReports,
    } = input;

    const reportPath = scratchReportPath(lumpName);

    return async ({ agent, shell, workspacePath, log }) => {
        const absReportPath = path.join(workspacePath, reportPath);
        await mkdir(path.dirname(absReportPath), { recursive: true });
        await rm(absReportPath, { force: true }).catch(() => undefined);

        const pendingReports = await loadPendingReports({ workspacePath, lumpName }).catch((error: unknown) => {
            log(`reportWorkflow: failed to list open PRs for ${lumpName}: ${String(error)}`);
            return [] as PendingPrReport[];
        });

        try {
            const session = await agent.session();
            mustSucceed(await session.prompt(skillPrompt({
                skill,
                reportPath,
                task,
                commitType,
                extraReading,
                pendingReports,
                allowNoChange,
            })));

            if (allowNoChange && !(await hasWorkingTreeChanges(workspacePath))) {
                return {
                    succeeded: true,
                    push: false,
                    message: 'No qualifying change found; nothing to push.',
                };
            }

            const artifact = await requireArtifact({
                session,
                workspacePath,
                path: reportPath,
            });
            if (!artifact.succeeded) {
                return { succeeded: false, message: `Missing PR report at ${reportPath}.` };
            }

            let activeSession = session;
            if (reviewPrompt !== undefined) {
                const reviewer = await agent.session();
                mustSucceed(await reviewer.prompt(reviewPrompt({ reportPath, skill }), { label: 'review' }));
                if (allowNoChange && !(await hasWorkingTreeChanges(workspacePath))) {
                    return {
                        succeeded: true,
                        push: false,
                        message: 'Reviewer reverted change; nothing to push.',
                    };
                }
                const reviewedArtifact = await requireArtifact({
                    session: reviewer,
                    workspacePath,
                    path: reportPath,
                });
                if (!reviewedArtifact.succeeded) {
                    return { succeeded: false, message: `Missing PR report at ${reportPath} after review.` };
                }
                // The reviewer changed the code last, so it fixes any failing checks.
                activeSession = reviewer;
            }

            let succeeded = true;
            if (check !== undefined) {
                const result = await retryUntilGreen({
                    session: activeSession,
                    shell,
                    check,
                    maxAttempts,
                    fixPrompt(failed) {
                        return fixPromptText({ skill, output: failed.output });
                    },
                });
                succeeded = result.succeeded;
            }

            const message = await readReportMessage(absReportPath);
            return {
                succeeded,
                message,
                ...(commitType !== undefined
                    ? {
                        commitMessage: formatReportCommitMessage({
                            commitType,
                            report: message,
                            fallbackSubject: `${lumpName} update`,
                        }),
                    }
                    : {}),
            };
        } finally {
            await rm(absReportPath, { force: true }).catch(() => undefined);
        }
    };
}

function skillPrompt(input: {
    skill: string;
    reportPath: string;
    task: string;
    commitType?: string;
    extraReading?: string[];
    pendingReports: PendingPrReport[];
    allowNoChange: boolean;
}): string {
    const lines = [`Follow @${input.skill}`];
    const reading = readingLine(input.extraReading);
    if (reading !== undefined) {
        lines.push(reading);
    }
    lines.push(
        `Write the PR report (which will be used as the GitHub PR body, not committed) to @${input.reportPath} and ${input.task}.`,
    );
    if (input.commitType !== undefined) {
        lines.push(
            `Start @${input.reportPath} with a short H1 heading (\`# <scope>: <summary>\`, <= 72 chars including \`${input.commitType}(<scope>): \`) — it becomes the git commit subject and PR title.`,
        );
    }
    if (input.allowNoChange) {
        lines.push(
            `If you find nothing meeting the skill's bar outside any pending PRs below, leave the working tree clean (do not edit any files and do not write @${input.reportPath}) and stop.`,
        );
    }
    if (input.pendingReports.length > 0) {
        lines.push(
            '',
            '## Pending review (do not duplicate)',
            '',
            'The following PRs are already open for review for this lump. Pick a different issue or target so you do not duplicate their work:',
        );
        for (const pr of input.pendingReports) {
            const heading = pr.title ? `### PR #${pr.number} (${pr.branch}): ${pr.title}` : `### PR #${pr.number} (${pr.branch})`;
            lines.push('', heading, pr.body || '(no PR description)');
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

async function readReportMessage(absReportPath: string): Promise<string> {
    try {
        const text = (await readFile(absReportPath, 'utf8')).trim();
        if (text.length > 0) {
            return text;
        }
    } catch {
        // Fall through to fallback line when report is unreadable.
    }
    return 'No PR report content provided.';
}
