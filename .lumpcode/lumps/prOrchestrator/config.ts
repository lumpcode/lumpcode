import {
    type FollowupInput,
    type JsonObject,
    type JsonValue,
    type LumpVariables,
    listFollowups,
    mustSucceed,
    retryUntilGreen,
} from 'lumpcode';

import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

const POLL_INTERVAL_MS = 5 * 60_000;
const FAILED_CONFLICTS_KEY = 'failed-conflicts';
const MAX_FAILED_CACHE = 200;
const BASE_BRANCH = 'dev';
const LUMP_NAME = 'prOrchestrator';
const CONTEXT_NAME = BASE_BRANCH;

type OpenPrSummary = {
    number: number;
    headRefName: string;
    mergeable?: string;
    isDraft?: boolean;
};

function conflictPrompt(pr: OpenPrSummary): string {
    return [
        `PR #${pr.number} (${pr.headRefName} -> ${BASE_BRANCH}) has merge conflicts with origin/${BASE_BRANCH}.`,
        `A \`git merge origin/${BASE_BRANCH}\` is currently paused with conflicts in this worktree.`,
        '',
        '1. Inspect `git status` and the conflicted files (plus the branch report/spec if present).',
        `2. Resolve every merge conflict cleanly, preserving both origin/${BASE_BRANCH}'s recent changes and this PR's intent.`,
        '3. Leave no conflict markers or unmerged paths. Do not run `git commit` or `git push`.',
    ].join('\n');
}

function fixPrompt(pr: OpenPrSummary, output: string): string {
    const shown = output.length === 0 ? '(no output)' : output;
    return [
        `After resolving merge conflicts for PR #${pr.number} (${pr.headRefName}), the verification checks failed.`,
        'Fix the failure cleanly without widening the change. Do not commit or push.',
        '',
        'Verification output:',
        '',
        shown,
    ].join('\n');
}

async function listConflictingLumpPrs(
    shell: FollowupInput['shell'],
    log: (message: string) => void,
): Promise<OpenPrSummary[]> {
    const listed = await shell({
        executable: 'gh',
        args: [
            'pr',
            'list',
            '--base',
            BASE_BRANCH,
            '--state',
            'open',
            '--limit',
            '100',
            '--json',
            'number,headRefName,mergeable,isDraft',
        ],
    });
    if (!listed.succeeded) {
        log(`prOrchestrator: gh pr list failed: ${listed.output}`);
        return [];
    }
    try {
        const parsed = JSON.parse(listed.output) as unknown;
        if (!Array.isArray(parsed)) return [];
        return (parsed as OpenPrSummary[]).filter(
            (pr) =>
                typeof pr.number === 'number'
                && typeof pr.headRefName === 'string'
                && pr.headRefName.startsWith('lump/')
                && !pr.isDraft
                && pr.mergeable === 'CONFLICTING',
        );
    } catch (error) {
        log(`prOrchestrator: failed to parse gh pr list output: ${String(error)}`);
        return [];
    }
}

async function revParse(shell: FollowupInput['shell'], ref: string): Promise<string | undefined> {
    const res = await shell({ executable: 'git', args: ['rev-parse', '--verify', ref] });
    return res.succeeded ? res.output.trim() : undefined;
}

async function resetWorktree(shell: FollowupInput['shell']): Promise<void> {
    await shell({ executable: 'git', args: ['merge', '--abort'] });
    await shell({ executable: 'git', args: ['checkout', '--detach', `origin/${BASE_BRANCH}`] });
    await shell({ executable: 'git', args: ['clean', '-fd'] });
}

async function recordFailure(state: FollowupInput['state'], key: string): Promise<void> {
    const prev = (await state.get<string[]>(FAILED_CONFLICTS_KEY)) ?? [];
    if (prev.includes(key)) return;
    await state.set(FAILED_CONFLICTS_KEY, [...prev, key].slice(-MAX_FAILED_CACHE));
}

async function resolvePrConflict(
    input: FollowupInput<LumpVariables, JsonObject, JsonObject, JsonObject, JsonValue>,
    pr: OpenPrSummary,
    agent: FollowupInput['contexts'][number]['agent'],
): Promise<void> {
    const { git, shell, state, log } = input;
    await git.fetch([BASE_BRANCH, pr.headRefName]);
    const devSha = await revParse(shell, `origin/${BASE_BRANCH}`);
    const headSha = await revParse(shell, `origin/${pr.headRefName}`);
    if (!devSha || !headSha) return;

    const failedKey = `${pr.number}:${devSha}:${headSha}`;
    const failed = new Set((await state.get<string[]>(FAILED_CONFLICTS_KEY)) ?? []);
    if (failed.has(failedKey)) return;

    const checkedOut = await shell({
        executable: 'git',
        args: ['checkout', '--detach', `origin/${pr.headRefName}`],
    });
    if (!checkedOut.succeeded) {
        log(`prOrchestrator: checkout origin/${pr.headRefName} failed: ${checkedOut.output}`);
        return;
    }
    await shell({ executable: 'git', args: ['clean', '-fd'] });

    const merged = await shell({
        executable: 'git',
        args: ['merge', `origin/${BASE_BRANCH}`, '--no-edit'],
    });
    if (merged.succeeded) {
        await git.push({ to: pr.headRefName });
        log(`prOrchestrator: cleanly merged ${BASE_BRANCH} into #${pr.number} (${pr.headRefName})`);
        return;
    }

    try {
        const session = await agent.session();
        mustSucceed(await session.prompt(conflictPrompt(pr), { label: `merge-pr-${pr.number}` }));

        const unmerged = await shell({ executable: 'git', args: ['diff', '--name-only', '--diff-filter=U'] });
        if (!unmerged.succeeded || unmerged.output.trim().length > 0) {
            throw new Error(`unmerged files remain: ${unmerged.output.trim()}`);
        }

        const check = await retryUntilGreen({
            session,
            shell,
            check: ALL_UNITS_VALIDATE_COMMAND,
            maxAttempts: 2,
            fixPrompt: (res) => fixPrompt(pr, res.output),
        });
        if (!check.succeeded) {
            throw new Error('verification checks stayed red after conflict resolution');
        }

        const postUnmerged = await shell({ executable: 'git', args: ['diff', '--name-only', '--diff-filter=U'] });
        if (!postUnmerged.succeeded || postUnmerged.output.trim().length > 0) {
            throw new Error(`unmerged files remain after checks: ${postUnmerged.output.trim()}`);
        }

        await git.commit({ message: `Merge ${BASE_BRANCH} into ${pr.headRefName}` });
        await git.push({ to: pr.headRefName });
        log(`prOrchestrator: resolved conflicts and pushed #${pr.number} (${pr.headRefName})`);
    } catch (error) {
        log(`prOrchestrator: failed on #${pr.number} (${pr.headRefName}): ${String(error)}`);
        await recordFailure(state, failedKey);
    } finally {
        await resetWorktree(shell);
    }
}

export default defineLump({
    discoveryBranch: BASE_BRANCH,
    baseBranch: BASE_BRANCH,
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    contexts: async ({ projectRoot }) => {
        const running = await listFollowups({
            projectRoot,
            lumpName: LUMP_NAME,
            contextName: CONTEXT_NAME,
        });
        return running.length > 0 ? [] : [{ name: CONTEXT_NAME, variables: {} }];
    },
    async workflow() {
        return { succeeded: true, push: false, message: 'Started PR orchestrator followup.' };
    },
    async followup(input) {
        const { contexts, shell, lock, log, close, onClose } = input;
        const entry = contexts[0];
        if (entry === undefined) return close();

        let stopped = false;
        let running = false;
        const sweep = async () => {
            if (stopped || running) return;
            running = true;
            try {
                await lock(async () => {
                    const conflicting = await listConflictingLumpPrs(shell, log);
                    for (const pr of conflicting) {
                        if (stopped) return;
                        await resolvePrConflict(input, pr, entry.agent);
                    }
                });
            } catch (error) {
                log(`prOrchestrator: sweep failed: ${String(error)}`);
            } finally {
                running = false;
            }
        };

        const initial = setTimeout(() => void sweep(), 0);
        const timer = setInterval(() => void sweep(), POLL_INTERVAL_MS);
        onClose(({ reason }) => {
            stopped = true;
            clearTimeout(initial);
            clearInterval(timer);
            log(`prOrchestrator closed: ${reason}`);
        });
    },
});
