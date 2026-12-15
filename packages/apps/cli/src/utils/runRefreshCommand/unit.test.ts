import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { noopLogger } from '../noopLogger';
import { runRefreshCommand } from './main';

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('runRefreshCommand', () => {
    let cwd: string;

    beforeEach(async () => {
        cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'refresh-cmd-'));
    });

    afterEach(async () => {
        await fs.rm(cwd, { recursive: true, force: true });
    });

    it('runs in cwd with LUMPCODE_PROJECT_ROOT set to the main worktree', async () => {
        const result = await runRefreshCommand({
            cwd,
            command: 'printf "%s|%s" "$PWD" "$LUMPCODE_PROJECT_ROOT" > out.txt',
            projectRoot: '/main/worktree',
            logger: noopLogger,
        });
        expect(result.success).toBe(true);
        const [pwd, root] = readFileSync(path.join(cwd, 'out.txt'), 'utf8').split('|');
        expect(await fs.realpath(pwd!)).toBe(await fs.realpath(cwd));
        expect(root).toBe('/main/worktree');
    });

    it('fails on a non-zero exit', async () => {
        const result = await runRefreshCommand({ cwd, command: 'exit 3', projectRoot: cwd, logger: noopLogger });
        expect(result.success).toBe(false);
    });

    it('kills the command on timeout', async () => {
        const started = Date.now();
        const result = await runRefreshCommand({
            cwd,
            command: 'sleep 1 && touch late.txt; sleep 30',
            projectRoot: cwd,
            logger: noopLogger,
            timeoutMs: 200,
        });
        expect(result.success).toBe(false);
        expect(result.success ? '' : result.data).toMatch(/timed out/i);
        expect(Date.now() - started).toBeLessThan(5_000);
        await new Promise((resolve) => setTimeout(resolve, 1_300));
        await expect(fs.access(path.join(cwd, 'late.txt'))).rejects.toThrow();
    });
});
