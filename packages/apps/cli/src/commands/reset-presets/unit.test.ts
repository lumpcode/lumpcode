import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

import { CLI_VERSION } from '../../utils/cliVersion';
import { resolveInstalledPresetsDir } from '../../utils/ensurePresetCommandsInstalled';
import { command as resetPresetsCommand } from './main';

const bundlePresetsDir = path.resolve(__dirname, '../../presets/commands');
const CUSTOM_GROK = 'export const command = () => ({ executable: "custom" });';

async function makeGlobalConfigFolder(): Promise<string> {
    const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-reset-presets-'));
    onTestFinished(() => fs.rm(globalConfigFolderPath, { recursive: true, force: true }));
    return globalConfigFolderPath;
}

describe('reset-presets command', () => {
    it('reinstalls the shipped presets', async () => {
        const globalConfigFolderPath = await makeGlobalConfigFolder();

        const handle = resetPresetsCommand.handlerMaker({ globalConfigFolderPath });
        const result = await handle({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.messages[0]).toContain('Reinstalled shipped preset command modules');
        }
    });

    it('rewrites the CLI_VERSION folder, leaves another version alone, and names the folder', async () => {
        const globalConfigFolderPath = await makeGlobalConfigFolder();
        const currentDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION });
        const otherDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.0.1-other' });
        for (const dir of [currentDir, otherDir]) {
            await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(path.join(dir, 'grok.js'), CUSTOM_GROK);
        }

        const handle = resetPresetsCommand.handlerMaker({ globalConfigFolderPath });
        const result = await handle({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual([`Reinstalled shipped preset command modules into ${currentDir}.`]);
        expect(await fs.readFile(path.join(currentDir, 'grok.js'), 'utf-8'))
            .toBe(await fs.readFile(path.join(bundlePresetsDir, 'grok.js'), 'utf-8'));
        expect(await fs.readFile(path.join(otherDir, 'grok.js'), 'utf-8')).toBe(CUSTOM_GROK);
    });

    it('describes the versioned folder', () => {
        expect(resetPresetsCommand.description).toContain('~/.lumpcode/commands/presets/<version>/');
    });
});
