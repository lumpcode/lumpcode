/**
 * Backlog cli-bundled-authoring-packages: a repo with no package.json runs TypeScript lumps that import
 * `lumpcode`, with only the `lumpcode` package installed; `@lumpcode/*` imports need a project install.
 * Spawns the `lumpcode` (cli-meta) bin, which passes its own folder to `@lumpcode/cli` as LUMPCODE_LIBRARY_DIR.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import cliPackageJson from '../../package.json';
import {
    defaultE2eTsLumpConfig,
    expectCliOk,
    expectMarkerOnRemote,
    runCli,
    useE2eProjects,
    type E2eProject,
} from './harness';

const META_BIN =
    process.env.LUMPCODE_E2E_META_ENTRY?.trim() || path.resolve(__dirname, '..', '..', '..', 'cli-meta', 'bin', 'lumpcode.js');
function packageVersion(packageJsonPath: string): string {
    return (JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as { version: string }).version;
}

const META_VERSION = packageVersion(path.join(path.dirname(META_BIN), '..', 'package.json'));
const CLI_VERSION = cliPackageJson.version;

/** Runs `lumpcode <args>` through the cli-meta bin with LUMPCODE_LIBRARY_DIR left for the bin to set. */
async function runLumpcode(project: E2eProject, args: string[]) {
    const previous = process.env.LUMPCODE_LIBRARY_DIR;
    delete process.env.LUMPCODE_LIBRARY_DIR;
    try {
        return await runCli({
            executable: process.execPath,
            projectRoot: project.projectRoot,
            homeDir: project.homeDir,
            args: [META_BIN, ...args],
            pathPrefix: project.pathPrefix,
        });
    } finally {
        if (previous !== undefined) process.env.LUMPCODE_LIBRARY_DIR = previous;
    }
}

function withImports(imports: string[], guard: string): string {
    return [...imports, '', guard, '', defaultE2eTsLumpConfig()].join('\n');
}

const FROM_LUMPCODE_TS = withImports(
    ["import { defineConfig, retryUntilGreen } from 'lumpcode';"],
    "if (typeof retryUntilGreen !== 'function' || typeof defineConfig !== 'function') throw new Error('lumpcode exports missing');",
);

const FROM_RECIPES_TS = withImports(
    ["import { retryUntilGreen } from '@lumpcode/recipes';"],
    "if (typeof retryUntilGreen !== 'function') throw new Error('@lumpcode/recipes exports missing');",
);

/** Files of a fake project install of `@lumpcode/recipes` at `version`, committed with the fixture repo. */
function projectRecipesFiles(version: string): Record<string, string> {
    const dir = 'node_modules/@lumpcode/recipes';
    return {
        [`${dir}/package.json`]: `${JSON.stringify({
            name: '@lumpcode/recipes',
            version,
            type: 'module',
            exports: { '.': { default: './index.js' }, './package.json': './package.json' },
        })}\n`,
        [`${dir}/index.js`]: 'export function retryUntilGreen() { return "project-copy"; }\n',
    };
}

type AuthoringEntry = { name: string; source: string; version: string };

describe.skip('E2E authoring packages come with lumpcode', () => {
    const { createProject } = useE2eProjects();

    it('AP1 a repo with no package.json plans and runs a lump importing lumpcode', async () => {
        const project = await createProject({
            lumps: [{ name: 'fromLumpcode', configTs: FROM_LUMPCODE_TS }],
        });
        await expect(fs.access(path.join(project.projectRoot, 'package.json'))).rejects.toThrow();
        await expect(fs.access(path.join(project.projectRoot, 'node_modules'))).rejects.toThrow();

        const planLumpcode = await runLumpcode(project, ['lump-plan', 'fromLumpcode', '--json']);
        expectCliOk(planLumpcode, 'lump-plan fromLumpcode');
        expect(planLumpcode.json.data?.authoringPackages as AuthoringEntry[]).toEqual([
            { name: 'lumpcode', source: 'lumpcode', version: META_VERSION },
        ]);

        expectCliOk(await runLumpcode(project, ['run', 'fromLumpcode', '--json']), 'run fromLumpcode');
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'fromLumpcode', contextName: 'README' });

        await expect(fs.access(path.join(project.projectRoot, 'package.json'))).rejects.toThrow();
    });

    it('AP2 the editor setup type-checks lumpcode imports with no install in the repo', async () => {
        const project = await createProject({
            lumps: [{ name: 'fromLumpcode', configTs: FROM_LUMPCODE_TS }],
        });

        // lump-create writes .lumpcode/tsconfig.json and .lumpcode/.types/.
        expectCliOk(await runLumpcode(project, ['lump-create', 'typedStub', '--json']), 'lump-create');
        const lumpcodeDir = path.join(project.projectRoot, '.lumpcode');
        await expect(fs.access(path.join(lumpcodeDir, 'tsconfig.json'))).resolves.toBeUndefined();
        expect((await fs.readFile(path.join(lumpcodeDir, '.types', '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
        const stub = await fs.readFile(path.join(lumpcodeDir, 'lumps', 'typedStub', 'config.ts'), 'utf-8');
        expect(stub).toContain("from 'lumpcode'");

        const tsc = createRequire(__filename).resolve('typescript/bin/tsc');
        const result = spawnSync(process.execPath, [tsc, '-p', path.join(lumpcodeDir, 'tsconfig.json')], {
            cwd: project.projectRoot,
            encoding: 'utf-8',
        });
        const output = `${result.stdout}\n${result.stderr}`;
        // No unresolved lumpcode / @lumpcode/* import, and no error in the lumps themselves.
        expect(output).not.toMatch(/TS2307[^\n]*['"](lumpcode|@lumpcode\/[^'"]+)['"]/);
        expect(output).not.toMatch(/lumps[\\/][^\n]*error TS/);
    });

    it('AP3 a project copy at another version wins, and run warns without changing the exit code', async () => {
        const project = await createProject({
            lumps: [{ name: 'fromRecipes', configTs: FROM_RECIPES_TS }],
            extraFiles: projectRecipesFiles('0.0.1'),
        });
        const warning = `@lumpcode/recipes 0.0.1 from the project differs from CLI ${CLI_VERSION}. Update it, or remove it to use the copy installed with lumpcode.`;

        const plan = await runLumpcode(project, ['lump-plan', 'fromRecipes', '--json']);
        expectCliOk(plan, 'lump-plan');
        expect(plan.json.data?.authoringPackages as AuthoringEntry[]).toEqual([
            { name: '@lumpcode/recipes', source: 'project', version: '0.0.1' },
        ]);
        expect(`${JSON.stringify(plan.json)}\n${plan.stdout}\n${plan.stderr}`).toContain(warning);

        const run = await runLumpcode(project, ['run', 'fromRecipes', '--json']);
        expectCliOk(run, 'run');
        expect(`${run.stdout}\n${run.stderr}`).toContain(warning);
        expectMarkerOnRemote({ remoteDir: project.remoteDir, lumpName: 'fromRecipes', contextName: 'README' });
    });

    it('AP4 a missing non-covered package says to install it in the project', async () => {
        const project = await createProject({
            lumps: [
                {
                    name: 'needsLeftPad',
                    configTs: withImports(["import leftPad from 'left-pad-not-installed';"], 'void leftPad;'),
                },
            ],
        });

        const plan = await runLumpcode(project, ['lump-plan', 'needsLeftPad', '--json']);
        expect(plan.code).not.toBe(0);
        expect(`${plan.stdout}\n${plan.stderr}`).toContain(
            'Install left-pad-not-installed in the project; only lumpcode comes with the lumpcode install.',
        );
    });

    it('AP5 without a project install, a @lumpcode/recipes import is rejected by the CLI and flagged by the editor', async () => {
        const project = await createProject({
            lumps: [{ name: 'fromRecipes', configTs: FROM_RECIPES_TS }],
        });

        const plan = await runLumpcode(project, ['lump-plan', 'fromRecipes', '--json']);
        expect(plan.code).not.toBe(0);
        expect(`${plan.stdout}\n${plan.stderr}`).toContain(
            'Cannot import @lumpcode/recipes: import from lumpcode instead, or add @lumpcode/recipes to the project.',
        );

        // The editor setup resolves lumpcode only, so it flags the same import the CLI rejects.
        expectCliOk(await runLumpcode(project, ['lump-create', 'typedStub', '--json']), 'lump-create');
        const lumpcodeDir = path.join(project.projectRoot, '.lumpcode');
        const tsc = createRequire(__filename).resolve('typescript/bin/tsc');
        const result = spawnSync(process.execPath, [tsc, '-p', path.join(lumpcodeDir, 'tsconfig.json')], {
            cwd: project.projectRoot,
            encoding: 'utf-8',
        });
        const output = `${result.stdout}\n${result.stderr}`;
        expect(output).toMatch(/TS2307[^\n]*['"]@lumpcode\/recipes['"]/);
        expect(output).not.toMatch(/TS2307[^\n]*['"]lumpcode['"]/);
    });
});
