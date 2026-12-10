import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { getJsConfigFromLumpName } from '../utils/getJsConfigFromLumpName';
import { MINIMAL_RUNNABLE_LUMP_CONFIG, runnableLumpConfigTsSource, writeRunnableLumpConfigTs } from './runnableLumpConfigTs';

describe('writeRunnableLumpConfigTs', () => {
    let tmpRoot: string | undefined;

    afterEach(async () => {
        if (tmpRoot !== undefined) {
            await fs.rm(tmpRoot, { recursive: true, force: true });
            tmpRoot = undefined;
        }
    });

    async function makeLocalConfigFolder(): Promise<string> {
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'write-runnable-lump-config-ts-'));
        return path.join(tmpRoot, '.lumpcode');
    }

    it('creates config.ts under .lumpcode/lumps/<lumpName>/ and returns the lump dir', async () => {
        const localConfigFolderPath = await makeLocalConfigFolder();

        const lumpDir = await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'alpha' });

        expect(lumpDir).toBe(path.join(localConfigFolderPath, 'lumps', 'alpha'));
        await expect(fs.access(path.join(lumpDir, 'config.ts'))).resolves.toBeUndefined();
        await expect(fs.access(path.join(lumpDir, 'config.json'))).rejects.toThrow();
    });

    it('creates parent directories when the lump dir is missing', async () => {
        const localConfigFolderPath = await makeLocalConfigFolder();

        const lumpDir = await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'nested-lump' });

        const st = await fs.stat(lumpDir);
        expect(st.isDirectory()).toBe(true);
    });

    it('loads as a workflow lump with the default fields', async () => {
        const localConfigFolderPath = await makeLocalConfigFolder();
        await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'alpha' });

        const loaded = await getJsConfigFromLumpName({ localConfigFolderPath, lumpName: 'alpha' });

        expect(loaded.success).toBe(true);
        if (!loaded.success) return;
        expect(typeof loaded.data.workflow).toBe('function');
        expect(loaded.data).toMatchObject({ ...MINIMAL_RUNNABLE_LUMP_CONFIG });
        expect(loaded.data).not.toHaveProperty('prompt');
        expect(loaded.data).not.toHaveProperty('steps');
    });

    it('shallow-merges configOverrides over MINIMAL_RUNNABLE_LUMP_CONFIG and omits undefined fields', async () => {
        const localConfigFolderPath = await makeLocalConfigFolder();
        await writeRunnableLumpConfigTs({
            localConfigFolderPath,
            lumpName: 'override',
            configOverrides: { discoveryBranch: 'main', disabled: true, command: undefined },
        });

        const loaded = await getJsConfigFromLumpName({ localConfigFolderPath, lumpName: 'override' });

        expect(loaded.success).toBe(true);
        if (!loaded.success) return;
        expect(loaded.data).toMatchObject({ contextListJson: [], discoveryBranch: 'main', disabled: true });
        expect(loaded.data).not.toHaveProperty('command');
        expect(typeof loaded.data.workflow).toBe('function');
    });

    it('uses workflowSource in place of the default workflow', () => {
        const source = runnableLumpConfigTsSource({
            fields: { command: 'copilot' },
            workflowSource: 'async () => ({ message: "custom" })',
        });

        expect(source).toContain('workflow: async () => ({ message: "custom" })');
        expect(source).not.toContain('agent.prompt');
    });
});
