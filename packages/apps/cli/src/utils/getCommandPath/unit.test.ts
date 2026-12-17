import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Logger } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { resolveInstalledPresetsDir } from '../ensurePresetCommandsInstalled';
import { getCommandPath, resetPresetDeprecationWarnings } from './main';

/** testImpl: the root fallback keeps the live cases running until resolveInstalledPresetsDir lands; impl removes it. */
function installedPresetsDir(globalConfigFolderPath: string): string {
    return resolveInstalledPresetsDir?.({ globalConfigFolderPath, version: CLI_VERSION })
        ?? path.join(globalConfigFolderPath, 'commands', 'presets');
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
                path.join(localConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "local" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "global" });',
            );
            await fs.copyFile(
                path.join(bundlePresetsDir, 'cursor.js'),
                path.join(presetsDir, 'cursor.js'),
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'cursor.js'));
        });
    });

    it('prefers global override over preset when project-local is missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "global" });',
            );
            await fs.copyFile(
                path.join(bundlePresetsDir, 'cursor.js'),
                path.join(presetsDir, 'cursor.js'),
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(globalConfigFolderPath, 'commands', 'cursor.js'));
        });
    });

    it.skip('falls back to the CLI_VERSION preset when project-local and global override are missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            const presetPath = path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'cursor.js');
            await fs.copyFile(path.join(bundlePresetsDir, 'cursor.js'), presetPath);

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(presetPath);
        });
    });

    it.skip('returns the versioned preset candidate path when no tier exists (load fails later)', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            const resolved = await getCommandPath('unknown-agent', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(
                path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'unknown-agent.js'),
            );
        });
    });

    it.skip('ignores a 0.11 preset at the root of commands/presets/', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.copyFile(
                path.join(bundlePresetsDir, 'cursor.js'),
                path.join(globalConfigFolderPath, 'commands', 'presets', 'cursor.js'),
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(
                path.join(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }), 'cursor.js'),
            );
        });
    });

    it('C1 prefers local .ts over local .js', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "local-js" });',
            );
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'cursor.ts'),
                'export const command = () => ({ executable: "local-ts" });',
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'cursor.ts'));
        });
    });

    it('C2 prefers local .js when no local .ts exists', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "local-js" });',
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'cursor.js'));
        });
    });

    it('C3 prefers global .ts over global .js when local is missing', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "global-js" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'cursor.ts'),
                'export const command = () => ({ executable: "global-ts" });',
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(globalConfigFolderPath, 'commands', 'cursor.ts'));
        });
    });

    it('C5 prefers local .js over global .ts', async () => {
        await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'commands', 'cursor.js'),
                'export const command = () => ({ executable: "local-js" });',
            );
            await fs.writeFile(
                path.join(globalConfigFolderPath, 'commands', 'cursor.ts'),
                'export const command = () => ({ executable: "global-ts" });',
            );

            const resolved = await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath });
            expect(resolved).toBe(path.join(localConfigFolderPath, 'commands', 'cursor.js'));
        });
    });

    describe('deprecated presets', () => {
        beforeEach(() => resetPresetDeprecationWarnings());

        function spyLogger(): Logger & { warn: ReturnType<typeof vi.fn> } {
            return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger & {
                warn: ReturnType<typeof vi.fn>;
            };
        }

        it('does not warn for the bundled cursor preset', async () => {
            await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
                await fs.copyFile(
                    path.join(bundlePresetsDir, 'cursor.js'),
                    path.join(presetsDir, 'cursor.js'),
                );
                const logger = spyLogger();

                await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath, logger });
                await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath, logger });

                expect(logger.warn).not.toHaveBeenCalled();
            });
        });

        it('does not warn for a project command named cursor', async () => {
            await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath }) => {
                await fs.writeFile(
                    path.join(localConfigFolderPath, 'commands', 'cursor.js'),
                    'export const command = () => ({ executable: "local" });',
                );
                const logger = spyLogger();

                await getCommandPath('cursor', { localConfigFolderPath, globalConfigFolderPath, logger });

                expect(logger.warn).not.toHaveBeenCalled();
            });
        });

        it('does not warn for the grok preset', async () => {
            await withTempDirs(async ({ localConfigFolderPath, globalConfigFolderPath, presetsDir }) => {
                await fs.copyFile(
                    path.join(bundlePresetsDir, 'grok.js'),
                    path.join(presetsDir, 'grok.js'),
                );
                const logger = spyLogger();

                await getCommandPath('grok', { localConfigFolderPath, globalConfigFolderPath, logger });

                expect(logger.warn).not.toHaveBeenCalled();
            });
        });
    });
});
