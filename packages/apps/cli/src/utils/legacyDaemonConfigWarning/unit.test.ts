import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { legacyDaemonConfigWarning, MIGRATE_DAEMONS_TO_GROUPS_URL } from './main';

describe('legacyDaemonConfigWarning (real repos)', () => {
    let projectRoot: string;
    let remoteDir: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir } = await createTempTestDirs({ prefix: 'lump-legacy-daemons-', global: false }));
        initBareRemoteAndCheckout({ projectRoot, remoteDir });
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir });
    });

    async function write(relativePath: string, content: string): Promise<void> {
        await fs.mkdir(path.dirname(path.join(projectRoot, relativePath)), { recursive: true });
        await fs.writeFile(path.join(projectRoot, relativePath), content, 'utf-8');
    }

    function commitAndPush(message: string): void {
        execGit('add -A', projectRoot);
        execGit(`commit -m "${message}"`, projectRoot);
        execGit('push origin main', projectRoot);
    }

    const warning = () => legacyDaemonConfigWarning({ projectRoot, localConfig: { primaryBranch: 'main' } });

    it('daemon files and no group at origin/<primary>: one warning linking the migration section', async () => {
        await write('.lumpcode/daemons/main.json', '{ "discoveryBranch": "main" }\n');
        commitAndPush('daemons');
        const text = await warning();
        expect(text).toContain('origin/main');
        expect(text).toContain('.lumpcode/daemons/');
        expect(text).toContain('schedules nothing');
        expect(text).toContain(MIGRATE_DAEMONS_TO_GROUPS_URL);
        expect(MIGRATE_DAEMONS_TO_GROUPS_URL).toBe('https://www.lumpcode.com/docs/reference/migrate-0-12#daemons-become-groups');
    });

    it('reads the primary branch from primaryBranches, globs skipped', async () => {
        await write('.lumpcode/daemons/main.json', '{}\n');
        commitAndPush('daemons');
        expect(await legacyDaemonConfigWarning({ projectRoot, localConfig: { primaryBranches: ['release/*', 'main'] } })).toContain('origin/main');
    });

    it('a group next to the daemon files: no warning', async () => {
        await write('.lumpcode/daemons/main.json', '{ "discoveryBranch": "main" }\n');
        await write('.lumpcode/groups/main.yml', 'discoveryBranch: main\n');
        commitAndPush('daemons and a group');
        expect(await warning()).toBeUndefined();
    });

    it('an empty daemons folder (only a non-group file in groups/ does not count as a group either way): no warning', async () => {
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'daemons'), { recursive: true });
        await write('.lumpcode/project.json', '{ "projectName": "p" }\n');
        commitAndPush('no daemons');
        expect(await warning()).toBeUndefined();
    });

    it('daemon files only on the main worktree\'s disk (not pushed): no warning', async () => {
        await write('.lumpcode/daemons/main.json', '{ "discoveryBranch": "main" }\n');
        execGit('add -A', projectRoot);
        execGit('commit -m "local only"', projectRoot);
        expect(await warning()).toBeUndefined();
    });

    it('daemon files removed on origin while the disk still has them: no warning', async () => {
        await write('.lumpcode/daemons/main.json', '{}\n');
        commitAndPush('daemons');
        execGit('rm -r -q .lumpcode/daemons', projectRoot);
        await write('.lumpcode/groups/main.json', '{ "discoveryBranch": "main" }\n');
        commitAndPush('daemons become groups');
        await write('.lumpcode/daemons/main.json', '{}\n');
        expect(await warning()).toBeUndefined();
    });

    it('an unreadable primary (only globs, or a missing remote ref): no warning, no throw', async () => {
        await write('.lumpcode/daemons/main.json', '{}\n');
        commitAndPush('daemons');
        expect(await legacyDaemonConfigWarning({ projectRoot, localConfig: { primaryBranches: ['release/*'] } })).toBeUndefined();
        expect(await legacyDaemonConfigWarning({ projectRoot, localConfig: { primaryBranch: 'nope' } })).toBeUndefined();
    });
});
