import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import {
    withTsLumpProject,
    writeLumpConfigTs,
} from '../../testing/tsLumpFixtures';
import { discoverLoadableLumpNames } from '../discoverLoadableLumpNames';
import { noopLogger } from '../noopLogger';
import { REMOVED_FIELD_MESSAGES, WORKFLOW_REQUIRED } from '../validateLumpJsConfigFields';
import { getJsConfigFromLumpName, JSON_LUMP_CONFIG_REMOVED } from './main';

function collectingLogger(warnings: string[]): Logger {
    return { ...noopLogger, warn: (message) => { warnings.push(message); } };
}

const minimalJsonConfig = `{
  "contextListJson": { "NAME": "{NAME}.md" },
  "prompt": { "promptTemplate": "Hi @{NAME}", "command": "claude" }
}`;

describe('getJsConfigFromLumpName', () => {
    it('G1 loads config.ts when it is the only config file', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'from-ts' }),
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(await result.data.workflow({} as never)).toEqual({ message: 'from-ts' });
        });
    });

    it('G2 prefers config.ts over config.js', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  lumpVariables: { source: 'ts' },
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'ts' }),
};`,
            );
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  lumpVariables: { source: 'js' },
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'js' }),
};`,
                'utf-8',
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.lumpVariables).toEqual({ source: 'ts' });
        });
    });

    it('G3 prefers config.ts over config.json', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  lumpVariables: { source: 'ts' },
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'ts' }),
};`,
            );
            await fs.writeFile(path.join(lumpDir, 'config.json'), minimalJsonConfig, 'utf-8');

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.lumpVariables).toEqual({ source: 'ts' });
        });
    });

    it('G4 prefers config.js over config.json', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  lumpVariables: { source: 'js' },
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'js' }),
};`,
                'utf-8',
            );
            await fs.writeFile(path.join(lumpDir, 'config.json'), minimalJsonConfig, 'utf-8');

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.lumpVariables).toEqual({ source: 'js' });
        });
    });

    it('G5 fails when no config file exists', async () => {
        await withTsLumpProject(async ({ localConfigFolderPath, lumpName }) => {
            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toContain(lumpName);
            expect(result.data).toMatch(/^No config\.ts or config\.js in /);
        });
    });

    it('G5b fails a JSON-only lump folder with the removal message', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await fs.writeFile(path.join(lumpDir, 'config.json'), minimalJsonConfig, 'utf-8');

            const warnings: string[] = [];
            const result = await getJsConfigFromLumpName({
                lumpName,
                localConfigFolderPath,
                logger: collectingLogger(warnings),
            });
            expect(result).toEqual({ success: false, data: JSON_LUMP_CONFIG_REMOVED });
            expect(warnings).toEqual([]);
        });
    });

    it('G6 returns structured failure for invalid config.ts', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await fs.writeFile(path.join(lumpDir, 'config.ts'), 'export default {', 'utf-8');

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).not.toMatch(/not found/i);
            expect(result.data).toMatch(/config\.ts|syntax|parse|transpile|error/i);
        });
    });

    it('G7 fails a config.ts with no workflow', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({ success: false, data: WORKFLOW_REQUIRED });
        });
    });

    it('G8 warns about removed fields through the logger and drops them from the config', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contextListJson: { NAME: '{NAME}.md' },
  steps: ['one'],
  prompt: 'two',
  registerCommands: ['claude'],
  workflow: async () => ({ message: 'ok' }),
};`,
            );

            const warnings: string[] = [];
            const result = await getJsConfigFromLumpName({
                lumpName,
                localConfigFolderPath,
                logger: collectingLogger(warnings),
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data).not.toHaveProperty('steps');
            expect(result.data).not.toHaveProperty('prompt');
            expect(result.data).not.toHaveProperty('registerCommands');
            expect(warnings).toEqual([
                REMOVED_FIELD_MESSAGES.steps,
                REMOVED_FIELD_MESSAGES.prompt,
                REMOVED_FIELD_MESSAGES.registerCommands,
            ]);
        });
    });
});

describe('discoverLoadableLumpNames with config.ts', () => {
    it('includes lumps that only have config.ts', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contextListJson: { NAME: '{NAME}.md' },
  command: 'claude',
  workflow: async () => ({ message: 'Hi' }),
};`,
            );

            const names = await discoverLoadableLumpNames({ localConfigFolderPath });
            expect(names).toEqual([lumpName]);
        });
    });
});
