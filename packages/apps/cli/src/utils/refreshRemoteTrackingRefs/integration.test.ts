import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { acquireGitCommonDirLock, type GitCommonDirLockContext } from '../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { pollUntil } from '../pollUntil';
import { readProcessStartId } from '../processStartId';
import {
    mirrorRefPrefix,
    refreshRemoteTrackingRefs,
    removeMirrorRefsOfDeadOwners,
    updateRefsTransaction,
} from './main';

let projectRoot: string;
let remoteDir: string;
let otherClone: string;
let gitLock: GitCommonDirLockContext;
const cleanup: string[] = [];

function rev(ref: string, cwd = projectRoot): string | undefined {
    try {
        return execGit(`rev-parse --verify -q ${ref}`, cwd);
    } catch {
        return undefined;
    }
}

function mirrorRefs(): string[] {
    return execGit(`for-each-ref '--format=%(refname)' ${mirrorRefPrefix}`, projectRoot)
        .split('\n')
        .filter(Boolean);
}

/** Commits on `branch` in the other clone and pushes it (creates the branch when new). */
function pushFromOther(branch: string, options: { force?: boolean; from?: string } = {}): string {
    execGit('fetch -q origin', otherClone);
    const base = options.from ?? (rev(`origin/${branch}`, otherClone) ? `origin/${branch}` : 'origin/main');
    execGit(`checkout -q -B ${branch} ${base}`, otherClone);
    execGit(`commit -q --allow-empty -m "${branch}-${Date.now()}-${Math.random()}"`, otherClone);
    execGit(`push -q ${options.force ? '-f ' : ''}origin ${branch}`, otherClone);
    return rev('HEAD', otherClone)!;
}

beforeEach(async () => {
    const dirs = await createTempTestDirs({ prefix: 'lump-ref-refresh-' });
    projectRoot = dirs.projectRoot;
    remoteDir = dirs.remoteDir;
    otherClone = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-ref-refresh-other-'));
    cleanup.push(projectRoot, remoteDir, otherClone, dirs.globalConfigFolderPath);
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    execGit(`clone -q ${remoteDir} .`, otherClone);
    execGit('config user.email t@t.t', otherClone);
    execGit('config user.name T', otherClone);
    gitLock = {
        globalConfigFolderPath: dirs.globalConfigFolderPath,
        gitCwd: projectRoot,
        lumpName: 'test',
        lockMode: 'wait',
    };
});

afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('refreshRemoteTrackingRefs', () => {
    it('does nothing when nothing differs', async () => {
        const before = rev('origin/main');
        const result = await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        expect(result.success).toBe(true);
        expect(rev('origin/main')).toBe(before);
        expect(mirrorRefs()).toEqual([]);
    });

    it('creates a new branch, updates a moved one, and removes its mirror refs', async () => {
        const main = pushFromOther('main');
        const feature = pushFromOther('feature');
        const result = await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        expect(result.success).toBe(true);
        expect(rev('origin/main')).toBe(main);
        expect(rev('origin/feature')).toBe(feature);
        expect(mirrorRefs()).toEqual([]);
    });

    it('a filter touches only its branches and deletes only filtered gone branches', async () => {
        pushFromOther('a');
        pushFromOther('b');
        pushFromOther('c');
        await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        const oldB = rev('origin/b');
        const newA = pushFromOther('a');
        pushFromOther('b');
        const mainBefore = rev('origin/main');
        // The bare remote's HEAD may be main (init.defaultBranch): allow deleting it.
        execGit('config receive.denyDeleteCurrent ignore', remoteDir);
        execGit('push -q origin --delete main c', otherClone);

        const result = await refreshRemoteTrackingRefs({ projectRoot, gitLock, branches: ['a', 'c'] });
        expect(result.success).toBe(true);
        expect(rev('origin/a')).toBe(newA);
        expect(rev('origin/b')).toBe(oldB);
        expect(rev('origin/main')).toBe(mainBefore);
        expect(rev('origin/c')).toBeUndefined();
    });

    it('deletes the tracking ref of a deleted remote branch', async () => {
        pushFromOther('doomed');
        await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        expect(rev('origin/doomed')).toBeDefined();
        execGit('push -q origin --delete doomed', otherClone);
        expect((await refreshRemoteTrackingRefs({ projectRoot, gitLock })).success).toBe(true);
        expect(rev('origin/doomed')).toBeUndefined();
    });

    it('applies a force-push', async () => {
        pushFromOther('f');
        await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        const rewritten = pushFromOther('f', { force: true, from: 'origin/main' });
        expect((await refreshRemoteTrackingRefs({ projectRoot, gitLock })).success).toBe(true);
        expect(rev('origin/f')).toBe(rewritten);
    });

    it('leaves origin/HEAD untouched', async () => {
        execGit('symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main', projectRoot);
        pushFromOther('main');
        expect((await refreshRemoteTrackingRefs({ projectRoot, gitLock })).success).toBe(true);
        expect(execGit('symbolic-ref refs/remotes/origin/HEAD', projectRoot)).toBe('refs/remotes/origin/main');
    });

    it('keeps a ref pushed while the refresh waits for the git lock, and --refmap= leaves origin/<b> to the transaction', async () => {
        const before = rev('origin/main');
        pushFromOther('main');
        const held = await acquireGitCommonDirLock(gitLock);
        if (!held.success) throw new Error('lock');
        const refresh = refreshRemoteTrackingRefs({ projectRoot, gitLock });
        await pollUntil({ timeoutError: "timed out", poll: async () => mirrorRefs().length > 0, timeoutMs: 10_000, intervalMs: 20 });
        expect(rev('origin/main')).toBe(before);

        execGit('commit -q --allow-empty -m pushed', projectRoot);
        execGit('push -q -f origin main', projectRoot);
        const pushed = rev('HEAD');
        await held.data();

        expect((await refresh).success).toBe(true);
        expect(rev('origin/main')).toBe(pushed);
        expect(mirrorRefs()).toEqual([]);
    });

    it('keeps a lump branch pushed while ls-remote is in flight', async () => {
        // The remote answers ls-remote, then stays busy: the push below lands after the remote
        // listed its refs but before ls-remote returns, so the listing lacks the new branch.
        const answered = path.join(otherClone, 'ls-remote-answered');
        const script = path.join(otherClone, 'answer-then-wait.sh');
        await fs.writeFile(script, `#!/bin/sh\ngit-upload-pack "$@"\necho x > "${answered}"\nsleep 2\n`, { mode: 0o755 });
        execGit(`config remote.origin.uploadpack ${script}`, projectRoot);
        const refresh = refreshRemoteTrackingRefs({ projectRoot, gitLock });
        await pollUntil({ timeoutError: 'timed out', poll: () => fs.access(answered).then(() => true, () => false), timeoutMs: 10_000, intervalMs: 20 });

        execGit('switch -q -c lump/l/c', projectRoot);
        execGit('commit -q --allow-empty -m marker', projectRoot);
        execGit('push -q origin lump/l/c', projectRoot);
        const pushed = rev('HEAD');

        expect((await refresh).success).toBe(true);
        expect(rev('origin/lump/l/c')).toBe(pushed);
    });

    it('a branch deleted between ls-remote and the fetch: the refresh lists again, retries once, and refreshes the others', async () => {
        pushFromOther('doomed');
        const moved = pushFromOther('main');
        const deletedMarker = path.join(otherClone, 'doomed-deleted');
        const script = path.join(otherClone, 'delete-after-ls-remote.sh');
        // The first upload-pack (ls-remote) answers with doomed, then the branch is deleted before the fetch.
        await fs.writeFile(
            script,
            `#!/bin/sh\ngit-upload-pack "$@"\ncode=$?\nif [ ! -f "${deletedMarker}" ]; then touch "${deletedMarker}"; git --git-dir="${remoteDir}" update-ref -d refs/heads/doomed; fi\nexit $code\n`,
            { mode: 0o755 },
        );
        execGit(`config remote.origin.uploadpack ${script}`, projectRoot);

        const refreshed = await refreshRemoteTrackingRefs({ projectRoot, gitLock });

        expect(refreshed.success).toBe(true);
        expect(await fs.access(deletedMarker).then(() => true, () => false)).toBe(true);
        expect(rev('origin/main')).toBe(moved);
        expect(rev('origin/doomed')).toBeUndefined();
        expect(mirrorRefs()).toEqual([]);
    });

    it('two overlapping refreshes never move a ref back', async () => {
        const v0 = rev('origin/main');
        const held = await acquireGitCommonDirLock(gitLock);
        if (!held.success) throw new Error('lock');
        const v1 = pushFromOther('main');
        const first = refreshRemoteTrackingRefs({ projectRoot, gitLock });
        await pollUntil({ timeoutError: "timed out", poll: async () => mirrorRefs().length === 1, timeoutMs: 10_000, intervalMs: 20 });
        const v2 = pushFromOther('main');
        const second = refreshRemoteTrackingRefs({ projectRoot, gitLock });
        await pollUntil({ timeoutError: "timed out", poll: async () => mirrorRefs().length === 2, timeoutMs: 10_000, intervalMs: 20 });
        await held.data();

        const results = await Promise.all([first, second]);
        expect(results.every((r) => r.success)).toBe(true);
        expect([v1, v2]).toContain(rev('origin/main'));
        expect(rev('origin/main')).not.toBe(v0);
        await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        expect(rev('origin/main')).toBe(v2);
    });

    it('does not hold the git lock while the fetch runs', async () => {
        const counter = path.join(otherClone, 'upload-pack-calls');
        const script = path.join(otherClone, 'slow-upload-pack.sh');
        await fs.writeFile(script, `#!/bin/sh\necho x >> "${counter}"\nsleep 1\nexec git-upload-pack "$@"\n`, {
            mode: 0o755,
        });
        execGit(`config remote.origin.uploadpack ${script}`, projectRoot);
        const moved = pushFromOther('main');

        const refresh = refreshRemoteTrackingRefs({ projectRoot, gitLock });
        await pollUntil({
            timeoutError: "timed out", poll: async () => (await fs.readFile(counter, 'utf8').catch(() => '')).split('\n').length > 2,
            timeoutMs: 10_000,
            intervalMs: 20,
        });
        const acquired = await acquireGitCommonDirLock({ ...gitLock, lockMode: 'fail' });
        expect(acquired.success).toBe(true);
        if (acquired.success) await acquired.data();

        expect((await refresh).success).toBe(true);
        expect(rev('origin/main')).toBe(moved);
    });

    it('returns a Failure and changes no ref when the remote is unreachable', async () => {
        pushFromOther('main');
        const before = rev('origin/main');
        execGit(`remote set-url origin ${path.join(remoteDir, 'missing')}`, projectRoot);
        const result = await refreshRemoteTrackingRefs({ projectRoot, gitLock });
        expect(result.success).toBe(false);
        expect(rev('origin/main')).toBe(before);
    });
});

describe('updateRefsTransaction', () => {
    it('aborts the whole transaction on a wrong old value', async () => {
        const main = rev('origin/main')!;
        const other = pushFromOther('other');
        const result = await updateRefsTransaction({
            cwd: projectRoot,
            commands: [`create refs/remotes/origin/new ${main}`, `update refs/remotes/origin/main ${other} ${other}`],
        });
        expect(result.success).toBe(false);
        expect(rev('origin/new')).toBeUndefined();
        expect(rev('origin/main')).toBe(main);
    });
});

describe('removeMirrorRefsOfDeadOwners', () => {
    it("deletes a dead owner's mirror refs and keeps the current process's", async () => {
        const main = rev('origin/main')!;
        const dead = `${mirrorRefPrefix}999999999-1/1/main`;
        const pidReused = `${mirrorRefPrefix}${process.pid}-not-my-start-id/1/main`;
        const own = `${mirrorRefPrefix}${process.pid}-${(await readProcessStartId(process.pid)) ?? 'x'}/1/main`;
        for (const ref of [dead, pidReused, own]) execGit(`update-ref ${ref} ${main}`, projectRoot);

        expect((await removeMirrorRefsOfDeadOwners({ projectRoot, gitLock })).success).toBe(true);
        expect(mirrorRefs()).toEqual([own]);
    });
});
