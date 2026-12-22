import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

import * as core from '@lumpcode/core';

import {
    createTempTestDirs,
    execGit,
    initBareRemoteAndCheckout,
    removeTempTestDirs,
} from '../../../utils';
import * as installRunAbortHandlersModule from '../../../utils/installRunAbortHandlers';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import * as runLumpFromLumpNameModule from '../../../utils/runLumpFromLumpName';
import type { RunIndependentLumpExecutionFn } from '../../../utils/runIndependentLumpExecution';
import { killWorkerFixtures, WORKER_PROCESS_FIXTURE, workerSnapshot } from '../../../testing/workerProcessFixture';
import { command, type Injections, type SetupPrompter } from '../main';

const README_CONTEXT = { name: 'README', variables: { FILE: 'README.md' } };
const ORIGINAL_PATH = process.env.PATH;
const WORKER_URL = 'https://www.lumpcode.com/docs/start/worker';
const AGENTS_DOCS = 'docs/author/agents';

function defaultPrompter(overrides: Partial<SetupPrompter> = {}): SetupPrompter {
    return {
        // Never run a real npm install of the authoring packages from these tests.
        confirm: async ({ message, defaultValue }) => (/cli-utils|recipes/i.test(message) ? false : defaultValue),
        select: async ({ choices }) => choices[0]!.value,
        input: async ({ defaultValue }) => defaultValue ?? '',
        pause: async () => {},
        ...overrides,
    };
}

function pushedFirstRun(): Mock<RunIndependentLumpExecutionFn> {
    return vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(
        core.success({
            kind: 'executed' as const,
            lumpExecution: {
                version: 1 as const,
                id: 'le-readme0000000000',
                createdAt: '2026-12-15T00:00:00.000Z',
                trigger: 'run' as const,
                lumpName: 'myFirstLump',
                discoveryBranch: 'main',
                plannedSha: 'abc',
                baseBranch: 'main',
                contextNames: ['README'],
                branchSuffix: 'README',
            },
            result: { status: 'pushed' as const, finishedAt: '2026-12-15T00:01:00.000Z', branch: 'lump/myFirstLump/README' },
            notes: [],
        }),
    );
}

function makeHandler(injections: Injections = {}) {
    return command.handlerMaker({ isInteractive: () => true, runIndependentLumpExecution: pushedFirstRun(), ...injections });
}

function isolatedPath(binDir: string): string {
    const dirs = [binDir, path.dirname(process.execPath)];
    try {
        const git = execSync(process.platform === 'win32' ? 'where git' : 'command -v git', {
            encoding: 'utf-8',
        })
            .split(/\r?\n/)[0]
            ?.trim();
        if (git) dirs.push(path.dirname(git));
    } catch {
        // keep node + bin dir
    }
    return dirs.join(path.delimiter);
}

async function writeFakeBin(binDir: string, name: string) {
    await fs.mkdir(binDir, { recursive: true });
    if (process.platform === 'win32') {
        await fs.writeFile(path.join(binDir, `${name}.cmd`), '@echo off\r\nexit /b 0\r\n');
        return;
    }
    await fs.writeFile(path.join(binDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function resolveOnPath(name: string): string | undefined {
    if (name === 'node') return process.execPath;
    try {
        return execSync(process.platform === 'win32' ? `where ${name}` : `command -v ${name}`, {
            encoding: 'utf-8',
        })
            .split(/\r?\n/)[0]
            ?.trim();
    } catch {
        return undefined;
    }
}

/** PATH dir with only the named tools, so sibling agent bins (e.g. opencode next to node) stay off PATH. */
async function writeToolShims(binDir: string, names: string[]) {
    await fs.mkdir(binDir, { recursive: true });
    for (const name of names) {
        const target = resolveOnPath(name);
        if (!target) continue;
        if (process.platform === 'win32') {
            await fs.writeFile(path.join(binDir, `${name}.cmd`), `@echo off\r\n"${target}" %*\r\n`);
            continue;
        }
        await fs.writeFile(
            path.join(binDir, name),
            `#!/bin/sh\nexec ${JSON.stringify(target)} "$@"\n`,
            { mode: 0o755 },
        );
    }
}

function planOk(
    projectRoot: string,
    contexts: typeof README_CONTEXT[],
): Awaited<ReturnType<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>> {
    return core.success({
        lumpName: 'myFirstLump',
        valid: true,
        disabled: false,
        discoveryBranch: 'main',
        baseBranch: 'main',
        executionWorkspacePath: projectRoot,
        mode: 'shared',
        contexts,
        todoContextNames: contexts.map((context) => context.name),
    });
}

/**
 * Skipped until `lumpcode setup` lands (setup-first-pr-drive).
 */
describe('setup command', () => {
    it('fails when stdin is not a TTY and points at project-setup', async () => {
        const result = await makeHandler({ isInteractive: () => false })({
            options: {},
            arguments: {},
        });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toMatch(/project-setup/);
    });

    it('fails when --json is set because setup is interactive', async () => {
        const result = await makeHandler()({ options: { json: true }, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toMatch(/interactive/i);
    });

    describe('fresh shared TypeScript drive', () => {
        let projectRoot: string;
        let remoteDir: string;
        let binDir: string;
        let runSpy: MockInstance<typeof runLumpFromLumpNameModule.runLumpFromLumpName>;
        let planSpy: MockInstance<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>;
        let globalConfigFolderPath: string;

        beforeEach(async () => {
            ({ projectRoot, remoteDir } = await createTempTestDirs({
                prefix: 'lump-setup-',
                global: false,
                mkdirLocalConfig: false,
            }));
            binDir = path.join(projectRoot, '.setup-bins');
            initBareRemoteAndCheckout({ projectRoot, remoteDir });
            await fs.writeFile(path.join(projectRoot, 'README.md'), '# hi\n');
            await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
            await fs.writeFile(path.join(projectRoot, 'src', 'index.ts'), 'export {};\n');
            await writeFakeBin(binDir, 'grok');
            process.env.PATH = isolatedPath(binDir);

            planSpy = vi.spyOn(planLumpFromJsConfigModule, 'planLumpFromJsConfig').mockResolvedValue(
                planOk(projectRoot, [README_CONTEXT]),
            );
            runSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
                core.success({
                    skipped: false,
                    result: {
                        branchName: 'lump/myFirstLump/README',
                        contextNames: ['README'],
                    },
                }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
            );
            globalConfigFolderPath = await fs.mkdtemp(path.join(path.dirname(projectRoot), 'lump-setup-global-'));
            vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers').mockReturnValue(() => {});
            const actualExecAsync = core.execAsync;
            vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
                if (/npx\s+skills\s+add/.test(String(cmd)) || /npm\s+install\s+@lumpcode\//.test(String(cmd))) {
                    return core.success({ stdout: '', stderr: '' });
                }
                return actualExecAsync(cmd, opts);
            });
        });

        afterEach(async () => {
            process.env.PATH = ORIGINAL_PATH;
            vi.restoreAllMocks();
            await killWorkerFixtures(globalConfigFolderPath);
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
            await removeTempTestDirs({ projectRoot, remoteDir });
        });

        function stubPath(fileName: string): string {
            return path.join(projectRoot, '.lumpcode', 'lumps', 'myFirstLump', fileName);
        }

        async function readStub(): Promise<string> {
            return fs.readFile(stubPath('config.ts'), 'utf-8');
        }

        async function runSetup(prompter: SetupPrompter = defaultPrompter()) {
            return makeHandler({ prompter, globalConfigFolderPath, entryScript: WORKER_PROCESS_FIXTURE })({
                options: { projectPath: projectRoot },
                arguments: {},
            });
        }

        it('walks shared TypeScript, cli-commits the allowlist, and runs in place on HEAD', async () => {
            await fs.writeFile(path.join(projectRoot, 'unrelated.txt'), 'leave me\n');
            const result = await runSetup();
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');

            const source = await readStub();
            expect(source).toContain('agent: { command: "grok" },');
            expect(source).toContain('async workflow({ context, agent })');
            expect(source).not.toMatch(/\bprompt:|\bbaseBranch\b/);
            expect(await fs.access(stubPath('config.json')).then(() => true, () => false)).toBe(false);

            const committed = execGit('diff-tree --no-commit-id --name-only -r HEAD', projectRoot);
            expect(committed.split('\n')).toContain('.lumpcode/.gitignore');
            expect(committed.split('\n')).not.toContain('.gitignore');
            expect(committed).toMatch(/\.lumpcode\/project\.json/);
            expect(committed).toMatch(/\.lumpcode\/lumps\//);
            expect(committed.split('\n')).toContain('.lumpcode/groups/global.json');
            expect(committed).not.toMatch(/local\.json/);
            expect(committed).not.toMatch(/unrelated\.txt/);
            expect(execGit('log -1 --pretty=%s', projectRoot)).toBe('Add Lumpcode setup and myFirstLump');

            expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({ lumpName: 'myFirstLump' }));
            expect(await workerSnapshot(globalConfigFolderPath)).toEqual([]);
            expect(result.data.data?.branchName).toBe('main');
            expect(result.data.messages.join('\n')).toMatch(/main/);
            expect(result.data.messages.join('\n')).toContain('leave a worker running');
            expect(result.data.messages.join('\n')).toContain(WORKER_URL);
            expect(result.data.messages.join('\n')).not.toMatch(/open[\s\S]*lump\//i);
        });

        it('retries a custom tag until getCommandPath hits a command file', async () => {
            const emptyBins = path.join(projectRoot, '.empty-bins');
            await writeToolShims(emptyBins, ['git', 'node']);
            process.env.PATH = emptyBins;
            let tagAsks = 0;
            const result = await runSetup(
                defaultPrompter({
                    input: async ({ message, defaultValue }) => {
                        if (!/command|tag|agent/i.test(message)) return defaultValue ?? '';
                        tagAsks += 1;
                        if (tagAsks === 1) return 'missing-agent';
                        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'commands'), { recursive: true });
                        await fs.writeFile(
                            path.join(projectRoot, '.lumpcode', 'commands', 'my-agent.js'),
                            'export async function command() { return null; }\n',
                        );
                        return 'my-agent';
                    },
                }),
            );
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.messages.join('\n')).toMatch(AGENTS_DOCS);
            expect(tagAsks).toBeGreaterThanOrEqual(2);
            expect(await readStub()).toContain('agent: { command: "my-agent" },');
        });

        it('accepts a shipped preset tag as custom tag before any config load installed the versioned presets folder', async () => {
            const emptyBins = path.join(projectRoot, '.empty-bins');
            await writeToolShims(emptyBins, ['git', 'node']);
            process.env.PATH = emptyBins;
            let tagAsks = 0;
            const result = await runSetup(
                defaultPrompter({
                    input: async ({ message, defaultValue }) => {
                        if (!/command|tag|agent/i.test(message)) return defaultValue ?? '';
                        tagAsks += 1;
                        if (tagAsks > 1) throw new Error('shipped preset tag was rejected');
                        return 'grok';
                    },
                }),
            );
            expect(result.success).toBe(true);
            expect(tagAsks).toBe(1);
            expect(await readStub()).toContain('agent: { command: "grok" },');
        });

        it('selects among several PATH presets instead of silently taking the first', async () => {
            await writeFakeBin(binDir, 'copilot');
            await writeFakeBin(binDir, 'claude');
            const selects: { message: string; values: string[] }[] = [];
            const result = await runSetup(
                defaultPrompter({
                    select: async ({ message, choices }) => {
                        selects.push({ message, values: choices.map((c) => c.value) });
                        if (/command|agent/i.test(message)) return 'copilot';
                        return choices[0]!.value;
                    },
                }),
            );
            expect(result.success).toBe(true);
            expect(selects.some((s) => s.values.includes('grok') && s.values.includes('copilot'))).toBe(true);
            expect(await readStub()).toContain('agent: { command: "copilot" },');
        });

        it('proposes the deepseek-harness tag when the dsh binary is on PATH', async () => {
            await writeFakeBin(binDir, 'dsh');
            const selects: { message: string; choices: { value: string; label?: string }[] }[] = [];
            const result = await runSetup(
                defaultPrompter({
                    select: async ({ message, choices }) => {
                        selects.push({ message, choices });
                        if (/command|agent/i.test(message)) return 'deepseek-harness';
                        return choices[0]!.value;
                    },
                }),
            );
            expect(result.success).toBe(true);
            expect(selects.some((s) => s.choices.some((c) => c.value === 'deepseek-harness'))).toBe(true);
            expect(await readStub()).toContain('agent: { command: "deepseek-harness" },');
        });

        it('warns and continues when skill install fails', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const actualExecAsync = core.execAsync;
            vi.spyOn(core, 'execBinary').mockResolvedValue(
                core.failure({ message: 'npx failed', binaryPath: 'npx', args: ['skills', 'add', 'lumpcode/skills'] }),
            );
            vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
                if (/npx\s+skills\s+add/.test(String(cmd))) {
                    return core.failure({
                        message: 'npx failed',
                        reason: 'exit' as const,
                        info: { command: String(cmd), stdout: '', stderr: 'npx failed' },
                    });
                }
                return actualExecAsync(cmd, opts);
            });
            const result = await runSetup();
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(runSpy).toHaveBeenCalled();
            const text = `${result.data.messages.join('\n')}\n${warnSpy.mock.calls.map((c) => String(c[0])).join('\n')}`;
            expect(text).toMatch(/skill/i);
        });

        it('returns to editLump when the plan has no contexts, then runs after a non-empty plan', async () => {
            planSpy
                .mockResolvedValueOnce(planOk(projectRoot, []))
                .mockResolvedValueOnce(planOk(projectRoot, [README_CONTEXT]));
            let pauses = 0;
            const result = await runSetup(defaultPrompter({ pause: async () => { pauses += 1; } }));
            expect(result.success).toBe(true);
            expect(pauses).toBeGreaterThanOrEqual(2);
            expect(runSpy).toHaveBeenCalledTimes(1);
        });

        it('does not run when commitPush cli git fails', async () => {
            const actualExecAsync = core.execAsync;
            vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
                if (/\bgit\b/.test(String(cmd)) && /\bcommit\b/.test(String(cmd))) {
                    return core.failure({
                        message: 'commit failed',
                        reason: 'exit' as const,
                        info: { command: String(cmd), stdout: '', stderr: 'commit failed' },
                    });
                }
                return actualExecAsync(cmd, opts);
            });
            const result = await runSetup();
            expect(result.success).toBe(false);
            expect(runSpy).not.toHaveBeenCalled();
        });

        const dedicated = (confirmWorker: boolean) =>
            defaultPrompter({
                confirm: async ({ message, defaultValue }) => (/worker running/i.test(message) ? confirmWorker : /cli-utils|recipes/i.test(message) ? false : defaultValue),
                select: async ({ message, choices }) => (/mode/i.test(message) ? 'dedicated' : choices[0]!.value),
            });

        it('accepting "Leave a worker running?" launches the worker: a supervisor lock holder and state.json running', async () => {
            const result = await runSetup(dedicated(true));
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            const workers = await workerSnapshot(globalConfigFolderPath);
            expect(workers).toEqual([{ projectName: expect.any(String), desired: 'running', supervisors: [expect.any(Number)] }]);
            const messages = result.data.messages.join('\n');
            expect(messages).toContain(`(pid ${workers[0]!.supervisors[0]})`);
            expect(messages).toContain('lumpcode worker-status');
            expect(messages).toContain('lumpcode worker-log');
            expect(messages).toContain('worker.log');
            expect(messages).toContain('lumpcode stop');
        });

        it('declining "Leave a worker running?" launches nothing', async () => {
            const result = await runSetup(dedicated(false));
            expect(result.success).toBe(true);
            expect(await workerSnapshot(globalConfigFolderPath)).toEqual([]);
        });

        it('runs the dedicated first run through runIndependentLumpExecution', async () => {
            const firstRun = pushedFirstRun();
            const result = await makeHandler({
                globalConfigFolderPath,
                entryScript: WORKER_PROCESS_FIXTURE,
                runIndependentLumpExecution: firstRun,
                prompter: defaultPrompter({
                    select: async ({ message, choices }) => (/mode/i.test(message) ? 'dedicated' : choices[0]!.value),
                }),
            })({ options: { projectPath: projectRoot }, arguments: {} });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(firstRun).toHaveBeenCalledWith(expect.objectContaining({ lumpName: 'myFirstLump', projectRoot, signal: expect.any(AbortSignal) }));
            expect(runSpy).not.toHaveBeenCalled();
            expect(result.data.data?.branchName).toBe('lump/myFirstLump/README');
        });

        it('scaffolds the global group and says to commit and push it', async () => {
            const result = await runSetup();
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            const group = JSON.parse(await fs.readFile(path.join(projectRoot, '.lumpcode', 'groups', 'global.json'), 'utf-8'));
            expect(group).toMatchObject({ discoveryBranch: 'main', cron: '*/5 * * * *' });
            expect(execGit('show origin/main:.lumpcode/groups/global.json', projectRoot)).toContain('"discoveryBranch": "main"');
            const text = result.data.messages.join('\n');
            expect(text).toContain('.lumpcode/groups/global.json');
            expect(text).toMatch(/commit and push/i);
            expect(await fs.readFile(path.join(projectRoot, '.lumpcode', '.gitignore'), 'utf-8')).toContain('/discovery/');
        });

        it('dedicated asks no workspace strategy and writes none', async () => {
            const selects: string[] = [];
            const inputs: string[] = [];
            const result = await runSetup(
                defaultPrompter({
                    select: async ({ message, choices }) => {
                        selects.push(message);
                        return /mode/i.test(message) ? 'dedicated' : choices[0]!.value;
                    },
                    input: async ({ message, defaultValue }) => {
                        inputs.push(message);
                        return defaultValue ?? '';
                    },
                }),
            );
            expect(result.success).toBe(true);
            expect(selects.some((message) => /strategy/i.test(message))).toBe(false);
            expect(inputs.some((message) => /maxParallelRun/i.test(message))).toBe(false);
            const local = JSON.parse(await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8'));
            expect(local).toEqual({ mode: 'dedicated' });
        });

        it('dedicated: an edit made after "Plan has no contexts" is pushed before the first run, which runs the edited lump; the main worktree keeps no uncommitted edit', async () => {
            planSpy
                .mockResolvedValueOnce(planOk(projectRoot, []))
                .mockResolvedValueOnce(planOk(projectRoot, [README_CONTEXT]));
            const EDIT = '// edited after an empty plan\n';
            const notes: string[] = [];
            let pauses = 0;
            const atFirstRun: { status?: string; pushedConfig?: string } = {};
            const firstRun = pushedFirstRun();
            firstRun.mockImplementationOnce(async (input) => {
                atFirstRun.status = execGit('status --porcelain -- .lumpcode', projectRoot);
                atFirstRun.pushedConfig = execGit('show origin/main:.lumpcode/lumps/myFirstLump/config.ts', projectRoot);
                return pushedFirstRun()(input);
            });
            const result = await makeHandler({
                globalConfigFolderPath,
                entryScript: WORKER_PROCESS_FIXTURE,
                runIndependentLumpExecution: firstRun,
                prompter: defaultPrompter({
                    select: async ({ message, choices }) => (/mode/i.test(message) ? 'dedicated' : choices[0]!.value),
                    pause: async ({ message }) => {
                        pauses += 1;
                        notes.push(message);
                        // The second pause follows "Plan has no contexts": the user edits the lump there.
                        if (pauses === 2) await fs.appendFile(stubPath('config.ts'), EDIT);
                    },
                }),
            })({ options: { projectPath: projectRoot }, arguments: {} });

            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.messages.join('\n')).toContain('Plan has no contexts');
            expect(firstRun).toHaveBeenCalledTimes(1);
            expect(atFirstRun.pushedConfig).toContain(EDIT.trim());
            expect(atFirstRun.status).toBe('');
            expect(execGit('log -1 --pretty=%s origin/main', projectRoot)).toBe('Edit myFirstLump');
            expect(result.data.data?.branchName).toBe('lump/myFirstLump/README');
        });

        it('asks for a dedicated wipe confirm', async () => {
            const confirms: string[] = [];
            const result = await runSetup(
                defaultPrompter({
                    confirm: async ({ message, defaultValue }) => {
                        confirms.push(message);
                        return defaultValue;
                    },
                    select: async ({ message, choices }) => {
                        if (/mode/i.test(message)) return 'dedicated';
                        return choices[0]!.value;
                    },
                }),
            );
            expect(result.success).toBe(true);
            expect(confirms.some((m) => /reset|wipe|this checkout/i.test(m))).toBe(true);
        });
    });
});
