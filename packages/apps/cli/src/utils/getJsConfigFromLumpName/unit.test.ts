import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
    withTsLumpProject,
    writeLumpConfigTs,
} from '../../testing/tsLumpFixtures';
import { discoverLoadableLumpNames } from '../discoverLoadableLumpNames';
import { MIGRATE_0_12_DOCS_URL, WORKFLOW_REQUIRED } from '../validateLumpJsConfigFields';
import { getJsConfigFromLumpName, JSON_LUMP_CONFIG_REMOVED } from './main';

const minimalJsonConfig = `{
  "contexts": [],
  "prompt": { "promptTemplate": "Hi @{NAME}", "command": "claude" }
}`;

describe('getJsConfigFromLumpName', () => {
    it('G1 loads config.ts when it is the only config file', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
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
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
  workflow: async () => ({ message: 'ts' }),
};`,
            );
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  lumpVariables: { source: 'js' },
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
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
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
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
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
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

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({ success: false, data: JSON_LUMP_CONFIG_REMOVED });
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
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({ success: false, data: WORKFLOW_REQUIRED });
        });
    });

    it('G8 fails a config.ts with steps, prompt and registerCommands, naming the three in one line', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  registerCommands: ['claude'],
  prompt: 'two',
  steps: ['one'],
  workflow: async () => ({ message: 'ok' }),
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({
                success: false,
                data: "Lump fields removed in 0.12.0: steps (write the lump's work as workflow), prompt (call agent.prompt() inside workflow), registerCommands (delete it: presets and command modules load on first use). "
                    + `See ${MIGRATE_0_12_DOCS_URL}`,
            });
        });
    });

    it('G9 fails a config.ts with skipCommitAndPush, naming it', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  skipCommitAndPush: true,
  workflow: async () => ({ message: 'ok' }),
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({
                success: false,
                data: 'Lump fields removed in 0.12.0: skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). '
                    + `See ${MIGRATE_0_12_DOCS_URL}`,
            });
        });
    });

    it('G10 fails a module path workflow, saying to import it', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await fs.writeFile(
                path.join(lumpDir, 'workflow.ts'),
                `export default async () => ({ message: 'from-module' });\n`,
                'utf-8',
            );
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  workflow: './workflow.ts',
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result).toEqual({
                success: false,
                data: "Function fields take a function since 0.12.0, not a module path: workflow ('./workflow.ts'). "
                    + "Import the module in config.ts and pass the function, for example: import workflow from './workflow.ts'. "
                    + `See ${MIGRATE_0_12_DOCS_URL}`,
            });
        });
    });

    it('G11 loads the same workflow module imported in config.ts', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await fs.writeFile(
                path.join(lumpDir, 'workflow.ts'),
                `export default async () => ({ message: 'from-module' });\n`,
                'utf-8',
            );
            await writeLumpConfigTs(
                lumpDir,
                `import workflow from './workflow.ts';

export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  workflow,
};`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(await result.data.workflow({} as never)).toEqual({ message: 'from-module' });
        });
    });

    it('G12 loads a lump that reuses another with one spread of lumpVariables', async () => {
        await withTsLumpProject(async ({ localConfigFolderPath, lumpDir, lumpName }) => {
            const baseDir = path.join(localConfigFolderPath, 'lumps', 'base');
            await fs.mkdir(baseDir, { recursive: true });
            await writeLumpConfigTs(
                baseDir,
                `export default {
  lumpVariables: { testCommand: 'npm test', other: 'kept' },
  contexts: [{ name: 'a', variables: { FILE: 'a.ts' } }],
  workflow: async () => ({ message: 'from-base' }),
};`,
            );
            await writeLumpConfigTs(
                lumpDir,
                `import base from '../base/config';

export default { ...base, lumpVariables: { ...base.lumpVariables, testCommand: 'npm run test:unit' } };`,
            );

            const result = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            const config = result.data as typeof result.data & { contexts?: unknown };
            expect(config.lumpVariables).toEqual({ testCommand: 'npm run test:unit', other: 'kept' });
            expect(config.contexts).toEqual([{ name: 'a', variables: { FILE: 'a.ts' } }]);
            expect(await config.workflow({} as never)).toEqual({ message: 'from-base' });
        }, { lumpName: 'reuse' });
    });
});

describe('discoverLoadableLumpNames with config.ts', () => {
    it('includes lumps that only have config.ts', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, lumpName }) => {
            await writeLumpConfigTs(
                lumpDir,
                `export default {
  contexts: [{ name: 'README', variables: { NAME: 'README.md' } }],
  agent: { command: 'claude' },
  workflow: async () => ({ message: 'Hi' }),
};`,
            );

            const names = await discoverLoadableLumpNames({ localConfigFolderPath });
            expect(names).toEqual([lumpName]);
        });
    });
});
