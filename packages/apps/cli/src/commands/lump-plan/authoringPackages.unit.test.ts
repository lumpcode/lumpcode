import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
    CLI_VERSION,
    createFakeLumpcodeLibrary,
    importFromLumpcodeMessage,
    INSTALL_LUMPCODE_MESSAGE,
    withLumpcodeLibraryDir,
    writeProjectAuthoringPackage,
} from '../../testing/authoringLibraryFixtures';
import { createTempTestDirs, initLocalGitRepo, removeTempTestDirs } from '../../utils';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { command } from './main';
import { inProcessBranchInspection } from '../../testing/inProcessBranchInspection';

type AuthoringPackageEntry = { name: string; source: 'project' | 'lumpcode'; version: string };

const LIBRARY_VERSION = '0.0.9';
const PROJECT_VERSION = '0.0.7';

function versionWarning(name: string, version: string): string {
    return `${name} ${version} from the project differs from CLI ${CLI_VERSION}. Update it, or remove it to use the copy installed with lumpcode.`;
}

const LUMPCODE_AND_RECIPES_CONFIG_TS = `import { defineConfig } from 'lumpcode';
import { recipesMarker } from '@lumpcode/recipes';

export default defineConfig({
  getContextListFn: () => [{ name: 'alpha', variables: { MARKER: recipesMarker } }],
  async workflow() {
    return { message: 'ok' };
  },
});
`;

const LUMPCODE_CONFIG_TS = `import { defineConfig, lumpcodeMarker } from 'lumpcode';

export default defineConfig({
  getContextListFn: () => [{ name: 'alpha', variables: { MARKER: lumpcodeMarker } }],
  async workflow() {
    return { message: 'ok' };
  },
});
`;

const CLI_UTILS_CONFIG_TS = `import { defineConfig } from '@lumpcode/cli-utils';

export default defineConfig({
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  async workflow() {
    return { message: 'ok' };
  },
});
`;

const NO_AUTHORING_IMPORT_CONFIG_TS = `import * as nodePath from 'node:path';

export default {
  getContextListFn: () => [{ name: nodePath.basename('alpha'), variables: {} }],
  async workflow() {
    return { message: 'ok' };
  },
};
`;

const KIT_HELPERS_CONFIG_TS = `import { fromPathTemplate, matchFiles } from 'lumpcode';

const docs = matchFiles((file) =>
  !file.isDir && file.path.startsWith('docs/') ? { name: 'doc-' + file.path.slice(5, -3), variables: { DOC: file.path } } : undefined);
const sources = fromPathTemplate({ FILE: 'src/{NAME}.ts' });

export default {
  contexts: async (input) => [...(await docs(input)), ...(await sources(input))],
  async workflow() {
    return { message: 'ok' };
  },
};
`;

/** The real kit helpers, from the cli-utils barrel the lumpcode root re-exports (sources, run by Vitest). */
const CLI_UTILS_RUNTIME = path.resolve(__dirname, '..', '..', '..', 'cli-utils', 'src', 'utils.ts');

type PlanHandler = ReturnType<typeof command.handlerMaker>;

describe('lump-plan authoring packages', () => {
    async function withProject(
        configTs: string,
        run: (input: {
            projectRoot: string;
            globalDir: string;
            plan: (options?: { json?: boolean; contexts?: boolean }) => ReturnType<PlanHandler>;
        }) => Promise<void>,
    ) {
        const dirs = await createTempTestDirs({ prefix: 'lump-plan-authoring-' });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        const lumpDir = path.join(localConfigFolderPath, 'lumps', 'my-lump');
        try {
            await fs.mkdir(lumpDir, { recursive: true });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'dedicated', primaryBranch: 'main' },
            });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'plan-authoring-test' },
            });
            initLocalGitRepo({ cwd: projectRoot });
            await fs.writeFile(path.join(lumpDir, 'config.ts'), configTs, 'utf-8');

            const handler = command.handlerMaker({
                projectRoot,

                runBranchInspection: inProcessBranchInspection({ projectRoot }),
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
            });
            await run({
                projectRoot,
                // Beside the project (never in a node_modules it walks up through); removed with the temp dirs.
                globalDir: path.join(globalConfigFolderPath!, 'npm-global'),
                plan: (options = {}) => handler({ options, arguments: { lumpName: 'my-lump' } }),
            });
        } finally {
            await removeTempTestDirs(dirs);
        }
    }

    it('LA1 prints one authoring line per authoring import after the summary lines, lumpcode from its install', async () => {
        await withProject(LUMPCODE_AND_RECIPES_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: CLI_VERSION });
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan();
                expect(result.success).toBe(true);
                if (!result.success) throw new Error('unreachable');

                const messages = result.data.messages;
                const authoringLines = messages.filter((line) => line.startsWith('authoring:'));
                expect(authoringLines.sort()).toEqual(
                    [
                        `authoring: lumpcode ${LIBRARY_VERSION} (installed with lumpcode)`,
                        `authoring: @lumpcode/recipes ${CLI_VERSION} (project)`,
                    ].sort(),
                );
                const lastSummaryIndex = messages.findIndex((line) => line.startsWith('disabled:'));
                expect(lastSummaryIndex).toBeGreaterThanOrEqual(0);
                for (const line of authoringLines) {
                    expect(messages.indexOf(line)).toBeGreaterThan(lastSummaryIndex);
                }
                // A library copy whose version differs from the CLI is not a warning.
                expect(messages.join('\n')).not.toContain('differs from CLI');
            });
        });
    });

    it('LA2 shows (project) and the version warning for a project copy at another version; still succeeds', async () => {
        await withProject(CLI_UTILS_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/cli-utils', version: PROJECT_VERSION });
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan();
                expect(result.success).toBe(true);
                if (!result.success) throw new Error('unreachable');

                expect(result.data.messages).toContain(`authoring: @lumpcode/cli-utils ${PROJECT_VERSION} (project)`);
                expect(result.data.messages).toContain(versionWarning('@lumpcode/cli-utils', PROJECT_VERSION));
            });
        });
    });

    it('LA3 does not warn when the project copy matches the CLI version', async () => {
        await withProject(CLI_UTILS_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/cli-utils', version: CLI_VERSION });
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan();
                expect(result.success).toBe(true);
                if (!result.success) throw new Error('unreachable');
                expect(result.data.messages).toContain(`authoring: @lumpcode/cli-utils ${CLI_VERSION} (project)`);
                expect(result.data.messages.join('\n')).not.toContain('differs from CLI');
            });
        });
    });

    it('LA4 --json returns authoringPackages with name, source and version', async () => {
        await withProject(LUMPCODE_AND_RECIPES_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: PROJECT_VERSION });
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan({ json: true });
                expect(result.success).toBe(true);
                if (!result.success) throw new Error('unreachable');

                const data = result.data.data as { authoringPackages?: AuthoringPackageEntry[] } | undefined;
                const entries = [...(data?.authoringPackages ?? [])].sort((a, b) => a.name.localeCompare(b.name));
                expect(entries).toEqual([
                    { name: '@lumpcode/recipes', source: 'project', version: PROJECT_VERSION },
                    { name: 'lumpcode', source: 'lumpcode', version: LIBRARY_VERSION },
                ]);
            });
        });
    });

    it('LA5 prints no authoring line and an empty authoringPackages when the lump imports no authoring package', async () => {
        await withProject(NO_AUTHORING_IMPORT_CONFIG_TS, async ({ globalDir, plan }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const human = await plan();
                expect(human.success).toBe(true);
                if (!human.success) throw new Error('unreachable');
                expect(human.data.messages.some((line) => line.startsWith('authoring:'))).toBe(false);

                const json = await plan({ json: true });
                expect(json.success).toBe(true);
                if (!json.success) throw new Error('unreachable');
                const data = json.data.data as { authoringPackages?: AuthoringPackageEntry[] } | undefined;
                expect(data?.authoringPackages ?? []).toEqual([]);
            });
        });
    });

    it('LA6 fails with the install-lumpcode message when no lumpcode copy exists and LUMPCODE_LIBRARY_DIR is unset', async () => {
        await withProject(LUMPCODE_CONFIG_TS, async ({ plan }) => {
            await withLumpcodeLibraryDir(undefined, async () => {
                const result = await plan();
                expect(result.success).toBe(false);
                expect(JSON.stringify(result.data)).toContain(JSON.stringify(INSTALL_LUMPCODE_MESSAGE).slice(1, -1));
            });
        });
    });

    it('LA7 writes .lumpcode/.types/ from LUMPCODE_LIBRARY_DIR and rewrites it after a CLI upgrade', async () => {
        await withProject(LUMPCODE_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });
            const typesDir = path.join(projectRoot, '.lumpcode', '.types');
            const recipesTypesDir = path.join(typesDir, 'lumpcode', 'node_modules', '@lumpcode', 'recipes');

            await withLumpcodeLibraryDir(libraryDir, async () => {
                expect((await plan()).success).toBe(true);
                expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
                await expect(fs.access(path.join(recipesTypesDir, 'index.d.ts'))).resolves.toBeUndefined();

                await fs.writeFile(path.join(typesDir, '.version'), '0.0.0-older-cli\n', 'utf-8');
                const stale = path.join(recipesTypesDir, 'stale.d.ts');
                await fs.writeFile(stale, 'export {};\n', 'utf-8');

                expect((await plan()).success).toBe(true);
                expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
                await expect(fs.access(stale)).rejects.toThrow();
            });
        });
    });

    it('LA8 fails a @lumpcode/* import with no project copy, even with LUMPCODE_LIBRARY_DIR set', async () => {
        await withProject(CLI_UTILS_CONFIG_TS, async ({ globalDir, plan }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan();
                expect(result.success).toBe(false);
                expect(JSON.stringify(result.data)).toContain(
                    JSON.stringify(importFromLumpcodeMessage('@lumpcode/cli-utils')).slice(1, -1),
                );
            });
        });
    });

    // contexts: unskip in the impl stage.
    it.skip('LA9 plans a lump importing matchFiles and fromPathTemplate from lumpcode with no project install', async () => {
        await withProject(KIT_HELPERS_CONFIG_TS, async ({ projectRoot, globalDir, plan }) => {
            await fs.mkdir(path.join(projectRoot, 'docs'), { recursive: true });
            await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
            await fs.writeFile(path.join(projectRoot, 'docs', 'intro.md'), '# intro\n');
            await fs.writeFile(path.join(projectRoot, 'src', 'alpha.ts'), 'export {};\n');
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: globalDir, version: LIBRARY_VERSION });
            await fs.appendFile(
                path.join(libraryDir, 'dist', 'index.js'),
                `export { fromPathTemplate, matchFiles } from ${JSON.stringify(CLI_UTILS_RUNTIME)};\n`,
            );

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const result = await plan({ json: true, contexts: true });
                expect(result.success).toBe(true);
                if (!result.success) throw new Error('unreachable');
                const data = result.data.data as {
                    contexts?: Array<{ name: string; variables: unknown }>;
                    authoringPackages?: AuthoringPackageEntry[];
                };
                expect(data.contexts).toEqual([
                    { name: 'doc-intro', variables: { DOC: 'docs/intro.md' } },
                    { name: 'alpha', variables: { FILE: 'src/alpha.ts' } },
                ]);
                expect(data.authoringPackages).toEqual([{ name: 'lumpcode', source: 'lumpcode', version: LIBRARY_VERSION }]);
            });
        });
    });
});
