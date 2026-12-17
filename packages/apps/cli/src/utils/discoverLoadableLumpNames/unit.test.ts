import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';

import { createSpyLogger } from '../../testing';
import { writeRunnableLumpConfigTs } from '../../testing/runnableLumpConfigTs';
import { JSON_LUMP_CONFIG_REMOVED } from '../getJsConfigFromLumpName';
import { MIGRATE_0_12_DOCS_URL } from '../validateLumpJsConfigFields';
import { discoverLoadableLumpNames, discoverLoadableLumps } from './main';

describe('discoverLoadableLumps', () => {
    let localConfigFolderPath: string;

    beforeEach(async () => {
        localConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-discover-loadable-'));
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
    });

    afterEach(async () => {
        await fs.rm(localConfigFolderPath, { recursive: true, force: true });
    });

    it('warns on invalid lump directories when logger is provided', async () => {
        await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'alpha' });
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps', 'v0.0.9'), { recursive: true });

        const logger = createSpyLogger();
        const lumps = await discoverLoadableLumps({ localConfigFolderPath, logger });

        expect(lumps.map((l) => l.lumpName)).toEqual(['alpha']);
        expect(lumps[0]?.jsConfig.contextListJson).toBeDefined();
        expect(logger.warnings).toEqual([
            `lump "v0.0.9": No config.ts or config.js in ${path.join(localConfigFolderPath, 'lumps', 'v0.0.9')}; skipping`,
        ]);
    });

    it('skips a JSON-only lump with the removal message', async () => {
        await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'alpha' });
        const legacyDir = path.join(localConfigFolderPath, 'lumps', 'legacy');
        await fs.mkdir(legacyDir, { recursive: true });
        await fs.writeFile(path.join(legacyDir, 'config.json'), '{ "contextListJson": {} }\n', 'utf-8');

        const logger = createSpyLogger();
        const lumps = await discoverLoadableLumps({ localConfigFolderPath, logger });

        expect(lumps.map((l) => l.lumpName)).toEqual(['alpha']);
        expect(logger.warnings).toEqual([`lump "legacy": ${JSON_LUMP_CONFIG_REMOVED}; skipping`]);
    });

    it('skips a lump with removed fields with the one-line removed-fields message (the worker path)', async () => {
        await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName: 'alpha' });
        const oldDir = path.join(localConfigFolderPath, 'lumps', 'old');
        await fs.mkdir(oldDir, { recursive: true });
        await fs.writeFile(
            path.join(oldDir, 'config.ts'),
            'export default { skipCommitAndPush: true, steps: [], contextListJson: [], async workflow() {} }\n',
            'utf-8',
        );

        const logger = createSpyLogger();
        const lumps = await discoverLoadableLumps({ localConfigFolderPath, logger });

        expect(lumps.map((l) => l.lumpName)).toEqual(['alpha']);
        expect(logger.warnings).toEqual([
            'lump "old": Lump fields removed in 0.12.0: steps (write the lump\'s work as workflow), '
                + 'skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). '
                + `See ${MIGRATE_0_12_DOCS_URL}; skipping`,
        ]);
    });

    it('does not warn when logger is omitted', async () => {
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps', 'empty'), { recursive: true });

        const names = await discoverLoadableLumpNames({ localConfigFolderPath });

        expect(names).toEqual([]);
    });
});
