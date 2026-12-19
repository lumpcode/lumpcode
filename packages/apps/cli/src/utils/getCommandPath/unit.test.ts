import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CLI_VERSION } from '../cliVersion';
import { resolveInstalledPresetsDir } from '../ensurePresetCommandsInstalled';
import { getCommandPath, removedPresetMessage } from './main';

function installedPresetsDir(globalConfigFolderPath: string): string {
    return resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION });
}

describe('getCommandPath', () => {
    const bundlePresetsDir = path.resolve(__dirname, '../../presets/commands');

    async function withTempDirs(
        fn: (dirs: {
            localConfigFolderPath: string;
            globalConfigFolderPath: string;
            presetsDir: string;
        }) => Promise<void>,
    ) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-getCommandPath-'));
        try {
            const localConfigFolderPath = path.join(root, 'local', '.lumpcode');
            const globalConfigFolderPath = path.join(root, 'global');
            await fs.mkdir(path.join(localConfigFolderPath, 'commands'), { recursive: true });
            const presetsDir = installedPresetsDir(globalConfigFolderPath);
            await fs.mkdir(presetsDir, { recursive: true });
            await fn({ localConfigFolderPath, globalConfigFolderPath, presetsDir });
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    }

    it('prefers project-local over global override and preset', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "local" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "global" });',
            );
            await fs.copyFile(
                path.join(bundlePresetsDir, 'grok.js'),
                path.join(presetsDir, 'grok.js'),
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'grok.js'));
        });
    });

    it('prefers global override over preset when project-local is missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "global" });',
            );
            await fs.copyFile(
                path.join(bundlePresetsDir, 'grok.js'),
                path.join(presetsDir, 'grok.js'),
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(globalConfigFolderPath, 'commands', 'grok.js'));
        });
    });

    it('falls back to the CLI_VERSION preset when project-local and global override are missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            const presetPath = path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'grok.js');
            await fs.copyFile(path.join(bundlePresetsDir, 'grok.js'), presetPath);

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(presetPath);
        });
    });

    it('returns the versioned preset candidate path when no tier exists (load fails later)', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            const resolved = await getCommandPath('unknown-agent', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(
                path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'unknown-agent.js'),
            );
        });
    });

    it('ignores a 0.11 preset at the root of commands/presets/', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.copyFile(
                path.join(bundlePresetsDir, 'grok.js'),
                path.join(globalConfigFolderPath, 'commands', 'presets', 'grok.js'),
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(
                path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'grok.js'),
            );
        });
    });

    it('C1 prefers local .ts over local .js', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "local-js" });',
            );
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'grok.ts'),
                'export const command = () => ({ executable: "local-ts" });',
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'grok.ts'));
        });
    });

    it('C2 prefers local .js when no local .ts exists', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "local-js" });',
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'grok.js'));
        });
    });

    it('C3 prefers global .ts over global .js when local is missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "global-js" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'grok.ts'),
                'export const command = () => ({ executable: "global-ts" });',
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(globalConfigFolderPath, 'commands', 'grok.ts'));
        });
    });

    it('C5 prefers local .js over global .ts', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'grok.js'),
                'export const command = () => ({ executable: "local-js" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'grok.ts'),
                'export const command = () => ({ executable: "global-ts" });',
            );

            const resolved = await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'grok.js'));
        });
    });

    describe('removed presets', () => {
        it('names grok and the migration page for the removed cursor preset', () => {
            expect(removedPresetMessage('cursor')).toBe(
                "The cursor preset was removed in 0.12.0: use command: 'grok' instead. See https://www.lumpcode.com/docs/reference/migrate-0-12",
            );
        });

        it('has no message for shipped presets, unknown tags or object keys', () => {
            for (const tag of ['grok', 'claude-code', 'copilot', 'opencode', 'codex', 'unknown-agent', 'toString', '__proto__']) {
                expect(removedPresetMessage(tag)).toBeUndefined();
            }
        });

        it('still resolves a project or global command named cursor', async () => {
            await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
                const globalCursor = path.join(globalConfigFolderPath, 'commands', 'cursor.ts');
                await fs.writeFile(globalCursor, 'export const command = () => ({ executable: "global" });');
                expect(await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath })).toBe(globalCursor);

                const localCursor = path.join(localConfigFolderPath, 'commands', 'cursor.js');
                await fs.writeFile(localCursor, 'export const command = () => ({ executable: "local" });');
                expect(await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath })).toBe(localCursor);
            });
        });

        it('returns the missing preset candidate for cursor when no custom command exists', async () => {
            await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
                expect(await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath })).toBe(
                    path.join(presetsDir, 'cursor.js'),
                );
            });
        });
    });
});
