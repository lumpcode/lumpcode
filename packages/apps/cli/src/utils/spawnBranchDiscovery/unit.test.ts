import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { BRANCH_DISCOVERY_READING_LINE, BRANCH_DISCOVERY_RESULT_PREFIX } from '../internalEntry';
import { spawnBranchDiscovery } from './main';

describe('spawnBranchDiscovery read timeout', () => {
    let tmp: string | undefined;
    afterEach(async () => {
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
        tmp = undefined;
    });

    /** A fake child bundle: `move` before its slot is in place, then `read`. */
    async function bundle(body: { moveMs: number; read: string }): Promise<string> {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-timeout-'));
        const file = path.join(tmp, 'bundle.cjs');
        await fs.writeFile(
            file,
            `process.on('SIGTERM', () => undefined); // a child whose user code never yields to the signal
setTimeout(() => {
    process.stdout.write(${JSON.stringify(`${BRANCH_DISCOVERY_READING_LINE}\n`)});
    ${body.read}
}, ${body.moveMs});
`,
        );
        return file;
    }

    const discover = (entryScript: string) =>
        spawnBranchDiscovery({
            projectRoot: os.tmpdir(),
            globalConfigFolderPath: os.tmpdir(),
            logger: createSpyLogger(),
            entryScript,
            readTimeoutMs: 300,
            killGraceMs: 200,
            discovery: { branch: 'main', lumps: [] },
        });

    it('a read that never ends is stopped, SIGKILL included, and fails with the reason', async () => {
        const startedAt = Date.now();
        const result = await discover(await bundle({ moveMs: 0, read: 'for (;;) {}' }));
        expect(result).toEqual({ success: false, data: expect.stringContaining('read timed out after 300 ms') });
        expect(Date.now() - startedAt).toBeLessThan(5_000);
    });

    it('a slow move does not count: the timeout starts once the slot is in place', async () => {
        const answer = JSON.stringify({ ok: true, branch: 'main', sha: 'a', moved: true, lines: [] });
        const result = await discover(await bundle({ moveMs: 800, read: `process.stdout.write(${JSON.stringify(BRANCH_DISCOVERY_RESULT_PREFIX)} + ${JSON.stringify(answer)} + '\\n'); process.exit(0);` }));
        expect(result).toEqual({ success: true, data: expect.objectContaining({ ok: true, branch: 'main' }) });
    });
});
