import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ignoreClosedOutputPipes', () => {
    let tmp: string | undefined;
    afterEach(async () => {
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
        tmp = undefined;
    });

    /** A child that logs for a while after its reader is gone, then writes `done`. */
    async function childOutlivingItsReader(guarded: boolean): Promise<{ done: boolean }> {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'closed-pipes-'));
        const done = path.join(tmp, 'done');
        const script = path.join(tmp, 'child.mjs');
        // Copied as .mts: Node strips its types and loads it as ESM (the package is CommonJS).
        const guard = path.join(tmp, 'guard.mts');
        await fs.copyFile(path.resolve(__dirname, 'main.ts'), guard);
        await fs.writeFile(
            script,
            `${guarded ? `const { ignoreClosedOutputPipes } = await import(${JSON.stringify(guard)}); ignoreClosedOutputPipes();` : ''}
for (let i = 0; i < 20; i++) {
    process.stderr.write('log line ' + i + '\\n');
    process.stdout.write('out line ' + i + '\\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
}
(await import('node:fs')).writeFileSync(${JSON.stringify(done)}, 'ok');
`,
        );
        const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', script], { stdio: ['ignore', 'pipe', 'pipe'] });
        // The reader goes away after the first line, as an orchestrator that exits.
        await new Promise((resolve) => child.stderr!.once('data', resolve));
        child.stdout!.destroy();
        child.stderr!.destroy();
        await new Promise((resolve) => child.on('exit', resolve));
        return { done: existsSync(done) };
    }

    it('a child keeps running and finishes its work after the parent stops reading its output', async () => {
        expect(await childOutlivingItsReader(true)).toEqual({ done: true });
    });

    it('without it, the child dies at its next write (the failure it prevents)', async () => {
        await vi.waitFor(async () => expect(await childOutlivingItsReader(false)).toEqual({ done: false }), { timeout: 5_000 });
    });
});
