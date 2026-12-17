import { spawn } from 'node:child_process';

import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { REFS_HEADS_PREFIX } from '../../consts';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { isOwnerProcessLive, readOwnStartId } from '../processStartId';

/** Private refs a refresh fetches into: `<mirrorRefPrefix><pid>-<startId>/<seq>/<branch>`. */
export const mirrorRefPrefix = 'refs/lumpcode/mirror/';

const TRACKING_PREFIX = 'refs/remotes/origin/';

/** git's error when a fetched branch no longer exists on the remote. */
const MISSING_REMOTE_REF = /couldn't find remote ref/i;

/** Distinguishes overlapping refreshes of one process (daemon lines share a pid). */
let refreshSequence = 0;

type RefValues = Map<string, string>;

/** A network call (ls-remote, fetch) that hangs (a black-holed connection, an SSH prompt) fails after this. */
export const DEFAULT_GIT_NETWORK_TIMEOUT_MS = 10 * 60_000;

function runGit(input: { cwd: string; args: string[]; stdin?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<Success<string> | Failure<string>> {
    return new Promise((resolve) => {
        const child = spawn('git', input.args, {
            cwd: input.cwd,
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
            // stdin is opened only for commands that read it (`update-ref --stdin`).
            stdio: [input.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const timer = input.timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                  timedOut = true;
                  stop();
              }, input.timeoutMs);
        // A killed git may leave a child (ssh, an upload-pack wrapper) holding the pipes open, and
        // 'close' waits for them: drop the pipes too.
        const stop = () => {
            child.kill('SIGKILL');
            child.stdout?.destroy();
            child.stderr?.destroy();
        };
        const onAbort = stop;
        input.signal?.addEventListener('abort', onAbort, { once: true });
        if (input.signal?.aborted) onAbort();
        child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('error', (error) => {
            clearTimeout(timer);
            input.signal?.removeEventListener('abort', onAbort);
            resolve(failure(`git ${input.args[0]} failed: ${error.message}`));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            input.signal?.removeEventListener('abort', onAbort);
            resolve(
                input.signal?.aborted
                    ? failure(`git ${input.args[0]} stopped: the caller is stopping`)
                    : timedOut
                    ? failure(`git ${input.args[0]} timed out after ${input.timeoutMs} ms`)
                    : code === 0
                      ? success(stdout)
                      : failure(`git ${input.args.join(' ')} failed (exit ${code}): ${stderr.trim()}`),
            );
        });
        if (child.stdin) {
            // git may exit before reading all of stdin (EPIPE); its exit code already reports the failure.
            child.stdin.on('error', () => undefined);
            child.stdin.end(input.stdin);
        }
    });
}

/** Branch -> hash from lines of `<hash><ws><ref>`, keeping refs under `prefix` (and the filter). */
function parseRefLines(input: { stdout: string; prefix: string; branches?: Set<string> }): RefValues {
    const values: RefValues = new Map();
    for (const line of input.stdout.split('\n')) {
        const [hash, ref] = line.trim().split(/\s+/);
        if (!hash || !ref?.startsWith(input.prefix)) continue;
        const branch = ref.slice(input.prefix.length);
        if (branch === 'HEAD' || (input.branches && !input.branches.has(branch))) continue;
        if (!values.has(branch)) values.set(branch, hash);
    }
    return values;
}

async function readRefs(input: { cwd: string; prefix: string; branches?: Set<string> }) {
    const listed = await runGit({
        cwd: input.cwd,
        args: ['for-each-ref', '--format=%(objectname) %(refname)', input.prefix],
    });
    return listed.success ? success(parseRefLines({ ...input, stdout: listed.data })) : listed;
}

/**
 * Runs `commands` (`update` / `create` / `delete` lines with old values) in one
 * `git update-ref --stdin` transaction: all applied, or none when any old value is wrong.
 */
export async function updateRefsTransaction(input: {
    cwd: string;
    commands: string[];
}): Promise<Success<void> | Failure<string>> {
    if (input.commands.length === 0) return success(undefined);
    const stdin = ['start', ...input.commands, 'prepare', 'commit', ''].join('\n');
    const result = await runGit({ cwd: input.cwd, args: ['update-ref', '--stdin'], stdin });
    return result.success ? success(undefined) : result;
}

function lockFailureMessage(data: string | { message: string }): string {
    return typeof data === 'string' ? data : data.message;
}

/**
 * Refreshes `refs/remotes/origin/*` (only `branches` when given; `origin/HEAD` never) from
 * `ls-remote`, read after the tracking refs. Changed branches are fetched outside the git lock into private mirror refs;
 * under the git lock, every tracking ref changed since the first read is skipped (a push or
 * another refresh moved it) and the rest is applied in one conditional transaction. Any
 * failure is returned; the caller must not treat it as "nothing finished".
 */
export async function refreshRemoteTrackingRefs(input: {
    projectRoot: string;
    branches?: string[];
    gitLock: GitCommonDirLockContext;
    /** Timeout of `ls-remote` and of the fetch. Default `DEFAULT_GIT_NETWORK_TIMEOUT_MS`. */
    networkTimeoutMs?: number;
    /** Kills `ls-remote` and the fetch (a stopping orchestrator): the refresh fails, the refs stay as they were. */
    signal?: AbortSignal;
}): Promise<Success<void> | Failure<string>> {
    const { projectRoot } = input;
    const timeoutMs = input.networkTimeoutMs ?? DEFAULT_GIT_NETWORK_TIMEOUT_MS;
    const filter = input.branches ? new Set(input.branches) : undefined;
    if (filter?.size === 0) return success(undefined);

    // The tracking refs are read before ls-remote: a branch pushed while ls-remote runs is then
    // missing from the first read, so it is never classed as gone (5f).
    const firstRead = await readRefs({ cwd: projectRoot, prefix: TRACKING_PREFIX, branches: filter });
    if (!firstRead.success) return firstRead;
    const local = firstRead.data;
    const listRemote = async () => {
        const lsRemote = await runGit({
            cwd: projectRoot,
            args: ['ls-remote', '--heads', 'origin', ...[...(filter ?? [])].map((b) => `${REFS_HEADS_PREFIX}${b}`)],
            timeoutMs,
            ...(input.signal ? { signal: input.signal } : {}),
        });
        if (!lsRemote.success) return lsRemote;
        const remote = parseRefLines({ stdout: lsRemote.data, prefix: REFS_HEADS_PREFIX, branches: filter });
        return success({
            changed: [...remote.keys()].filter((b) => remote.get(b) !== local.get(b)),
            gone: [...local.keys()].filter((b) => !remote.has(b)),
        });
    };
    const listed = await listRemote();
    if (!listed.success) return listed;
    let { changed, gone } = listed.data;
    if (changed.length === 0 && gone.length === 0) return success(undefined);

    const startId = await readOwnStartId();
    const mirrorPrefix = `${mirrorRefPrefix}${process.pid}-${startId}/${++refreshSequence}/`;
    const gitLock = { ...input.gitLock, gitCwd: projectRoot };
    let mirror: RefValues = new Map();
    let committed = false;
    let fetchedInto = false;
    try {
        const fetch = (branches: string[]) =>
            runGit({
                cwd: projectRoot,
                args: [
                    'fetch',
                    '--no-write-fetch-head',
                    '--no-auto-gc',
                    '--refmap=',
                    'origin',
                    ...branches.map((b) => `+${REFS_HEADS_PREFIX}${b}:${mirrorPrefix}${b}`),
                ],
                timeoutMs,
                ...(input.signal ? { signal: input.signal } : {}),
            });
        if (changed.length > 0) {
            fetchedInto = true;
            let fetched = await fetch(changed);
            // A branch ls-remote listed was deleted before the fetch: list again, retry once with the branches still there.
            if (!fetched.success && MISSING_REMOTE_REF.test(fetched.data)) {
                const again = await listRemote();
                if (!again.success) return again;
                ({ changed, gone } = again.data);
                fetched = changed.length > 0 ? await fetch(changed) : success('');
            }
            if (!fetched.success) return fetched;
            const mirrorRead = await readRefs({ cwd: projectRoot, prefix: mirrorPrefix });
            if (!mirrorRead.success) return mirrorRead;
            mirror = mirrorRead.data;
        }

        const locked = await withGitCommonDirLock({
            lock: gitLock,
            fn: async (): Promise<Success<void> | Failure<string>> => {
                const reRead = await readRefs({ cwd: projectRoot, prefix: TRACKING_PREFIX, branches: filter });
                if (!reRead.success) return reRead;
                const unchanged = (b: string) => reRead.data.get(b) === local.get(b);
                const commands: string[] = [];
                for (const b of changed) {
                    const target = mirror.get(b);
                    if (target === undefined || !unchanged(b)) continue;
                    const old = local.get(b);
                    commands.push(
                        old === undefined
                            ? `create ${TRACKING_PREFIX}${b} ${target}`
                            : `update ${TRACKING_PREFIX}${b} ${target} ${old}`,
                    );
                }
                for (const b of gone) {
                    if (unchanged(b)) commands.push(`delete ${TRACKING_PREFIX}${b} ${local.get(b)}`);
                }
                for (const [b, hash] of mirror) commands.push(`delete ${mirrorPrefix}${b} ${hash}`);
                const applied = await updateRefsTransaction({ cwd: projectRoot, commands });
                committed = applied.success;
                return applied;
            },
        });
        return locked.success ? locked.data : failure(lockFailureMessage(locked.data));
    } finally {
        if (!committed && fetchedInto) {
            await removeMirrorRefs({ projectRoot, gitLock, prefix: mirrorPrefix }).catch(() => undefined);
        }
    }
}

async function removeMirrorRefs(input: {
    projectRoot: string;
    gitLock: GitCommonDirLockContext;
    prefix: string;
    keepOwner?: (owner: string) => Promise<boolean>;
}): Promise<Success<void> | Failure<string>> {
    const locked = await withGitCommonDirLock({
        lock: input.gitLock,
        fn: async (): Promise<Success<void> | Failure<string>> => {
            const listed = await runGit({
                cwd: input.projectRoot,
                args: ['for-each-ref', '--format=%(objectname) %(refname)', input.prefix],
            });
            if (!listed.success) return listed;
            const commands: string[] = [];
            for (const line of listed.data.split('\n').filter(Boolean)) {
                const [hash, ref] = line.split(' ') as [string, string];
                const owner = ref.slice(mirrorRefPrefix.length).split('/')[0]!;
                if (input.keepOwner && (await input.keepOwner(owner))) continue;
                commands.push(`delete ${ref} ${hash}`);
            }
            return updateRefsTransaction({ cwd: input.projectRoot, commands });
        },
    });
    return locked.success ? locked.data : failure(lockFailureMessage(locked.data));
}

async function isMirrorOwnerLive(owner: string): Promise<boolean> {
    const match = /^(\d+)-(.+)$/.exec(owner);
    if (!match) return false;
    return isOwnerProcessLive({ pid: Number(match[1]), startId: match[2]! });
}

/**
 * Supervisor cleanup: deletes, under the git lock, the mirror refs of refreshes whose owner
 * process is dead or whose pid now belongs to another process (another start id).
 */
export async function removeMirrorRefsOfDeadOwners(input: {
    projectRoot: string;
    gitLock: GitCommonDirLockContext;
}): Promise<Success<void> | Failure<string>> {
    return removeMirrorRefs({
        projectRoot: input.projectRoot,
        gitLock: { ...input.gitLock, gitCwd: input.projectRoot },
        prefix: mirrorRefPrefix,
        keepOwner: isMirrorOwnerLive,
    });
}
