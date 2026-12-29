import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import {
    type FollowupInput,
    type JsonObject,
    type JsonValue,
    type LumpVariables,
    type PrReviewComment,
    listenPrComments,
} from 'lumpcode';

export const PR_FOLLOWUP_REPLY_TAG = '<!-- lumpcode-followup -->';

type OpenPrSuccess = {
    succeeded: true;
    id: string;
    url: string;
    created: boolean;
};

function isOpenPrSuccess(value: unknown): value is OpenPrSuccess {
    return (
        value !== null
        && typeof value === 'object'
        && (value as Record<string, unknown>).succeeded === true
        && typeof (value as Record<string, unknown>).id === 'string'
        && (value as Record<string, unknown>).id !== ''
    );
}

function reviewCommentPrompt(comment: PrReviewComment, replyRelativePath: string): string {
    const location = comment.path
        ? `${comment.path}${comment.line !== undefined ? `:${comment.line}` : ''}`
        : 'the PR';
    return [
        `A reviewer (@${comment.author || 'reviewer'}) left an inline comment on ${location} (${comment.url}):`,
        '',
        comment.body,
        '',
        'Handle this review comment:',
        '- If it asks a question or requests an explanation, answer clearly without editing tracked files.',
        '- If it requests a code or doc change, make the change and run the relevant package checks (build / typecheck / lint / tests) to verify it. Do not commit or push.',
        `- Write your concise markdown reply for the GitHub PR thread to @${replyRelativePath} (no preamble, just the reply body).`,
    ].join('\n');
}

async function readAndDeleteReplyFile(absPath: string): Promise<string> {
    try {
        return (await readFile(absPath, 'utf8')).trim();
    } catch {
        return '';
    } finally {
        await rm(absPath, { force: true }).catch(() => undefined);
    }
}

/**
 * Default PR-comment followup attached by `defineLump` when `OPEN_PR` is enabled and the lump
 * does not define its own `followup`. Replies are tagged with `PR_FOLLOWUP_REPLY_TAG` so the
 * listener always skips its own replies without loop risk.
 */
export async function prCommentsFollowup(
    input: FollowupInput<LumpVariables, JsonObject, JsonObject, JsonObject, JsonValue>,
): Promise<void> {
    const { branch, contexts, finishResult, workspacePath, git, shell, lock, state, close, onClose, log } = input;
    if (branch === undefined || !isOpenPrSuccess(finishResult)) {
        return close();
    }
    const prId = finishResult.id;

    listenPrComments(
        { provider: 'github', prId, branch, workspacePath, state, onClose, log },
        async (comment) => {
            if (comment.body.includes(PR_FOLLOWUP_REPLY_TAG)) return;

            await lock(async () => {
                await git.fetch([branch.name]);
                const ff = await shell({
                    executable: 'git',
                    args: ['merge', '--ff-only', `origin/${branch.name}`],
                });
                if (!ff.succeeded) {
                    throw new Error(`Could not fast-forward ${branch.name} from origin/${branch.name}: ${ff.output}`);
                }

                const target = (await contexts.ofCommit(comment.commitSha)) ?? contexts[0];
                if (target === undefined) return;

                const safeId = comment.id.replace(/[^a-zA-Z0-9_-]/g, '_');
                const replyRelativePath = `.lumpcode/.cache/pr-reply-${safeId}.md`;
                const replyAbsPath = path.join(workspacePath, replyRelativePath);
                await mkdir(path.dirname(replyAbsPath), { recursive: true });
                await rm(replyAbsPath, { force: true }).catch(() => undefined);

                const session = await target.agent.session({ name: 'pr-review' });
                const result = await session.prompt(reviewCommentPrompt(comment, replyRelativePath), {
                    label: `pr-comment-${comment.id}`,
                });
                const replyText = await readAndDeleteReplyFile(replyAbsPath);
                if (!result.succeeded) {
                    throw new Error(`Agent failed handling review comment ${comment.id} (exit ${result.exitCode ?? 'null'})`);
                }

                const { committed } = await git.commit({
                    message: `fix(review): address review comment ${comment.id}`,
                    context: target,
                });
                if (committed) {
                    await git.push();
                }

                const body = [
                    replyText || (committed ? 'Updated in a new commit.' : 'Reviewed the comment; no code changes were needed.'),
                    '',
                    PR_FOLLOWUP_REPLY_TAG,
                ].join('\n');
                const replied = await shell({
                    executable: 'gh',
                    args: [
                        'api',
                        `repos/{owner}/{repo}/pulls/${prId}/comments/${comment.id}/replies`,
                        '-f',
                        `body=${body}`,
                    ],
                });
                if (!replied.succeeded) {
                    log(`Failed to reply to review comment ${comment.id}: ${replied.output}`);
                }
            });
        },
    );

    onClose(({ reason }) => log(`PR followup for ${branch.name} closed: ${reason}`));
}
