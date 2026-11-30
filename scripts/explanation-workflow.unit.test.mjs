import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { explanationWorkflow } from '../.lumpcode/helpers/explanationWorkflow.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lumpsRoot = join(repoRoot, '.lumpcode', 'lumps');
const roots = [];

const POLISHER_NOTE = '.lumpcode/lumps/polisher/explanation.md';
const WRITER_NOTE = '.lumpcode/lumps/writer/explanation.md';
const POLISHER_SKILL = '.agents/skills/polisher/SKILL.md';
const TRIMMER_SKILL = '.agents/skills/trimmer/SKILL.md';
const WRITER_SKILL = '.agents/skills/writer/SKILL.md';
const BUILD_CHECK = 'npm run build && npm run check-types';

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

function tempRoot() {
    const root = mkdtempSync(join(tmpdir(), 'lump-explanation-workflow-'));
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (rel.startsWith('..') || rel === '') {
        throw new Error(`refusing to use a path outside os.tmpdir(): ${root}`);
    }
    roots.push(root);
    return root;
}

function writeNote(root, notePath, text) {
    const file = join(root, notePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
}

function agentResult(succeeded, output = '') {
    return {
        output,
        succeeded,
        exitCode: succeeded ? 0 : 1,
        timedOut: false,
    };
}

function shellResult(succeeded, output = '') {
    return {
        output,
        succeeded,
        exitCode: succeeded ? 0 : 1,
        timedOut: false,
    };
}

function fakeRuntime(promptResults) {
    const prompts = [];
    const calls = [];
    const session = {
        command: 'cursor',
        sessionId: 'session',
        async prompt(text) {
            prompts.push(text);
            return promptResults.shift() ?? agentResult(true, 'ok');
        },
    };
    return {
        prompts,
        calls,
        agent: {
            async session() {
                return session;
            },
            async prompt(text) {
                return session.prompt(text);
            },
        },
        shell: async (command) => {
            calls.push(command);
            return shellResult(true, '');
        },
    };
}

function workflowInput(runtime, workspacePath) {
    return {
        agent: runtime.agent,
        shell: runtime.shell,
        workspacePath,
        context: { name: 'note', variables: {} },
        lumpVariables: {},
        contextRunState: {},
        projectRoot: workspacePath,
        signal: new AbortController().signal,
        log() {},
    };
}

function fixPrompt(skill, output) {
    return [
        `The verification step failed. Stay inside @${skill} and fix the failure without widening the change.`,
        '',
        'Verification output:',
        '',
        output,
    ].join('\n');
}

const lumps = [
    {
        name: 'polisher',
        skill: POLISHER_SKILL,
        path: POLISHER_NOTE,
        task: 'make the one change it describes',
        check: BUILD_CHECK,
        prompt: [
            `Follow @${POLISHER_SKILL}`,
            `Write the review note to @${POLISHER_NOTE} and make the one change it describes.`,
        ].join('\n'),
    },
    {
        name: 'trimmer',
        skill: TRIMMER_SKILL,
        path: '.lumpcode/lumps/trimmer/explanation.md',
        task: 'make the one removal it describes',
        check: BUILD_CHECK,
        prompt: [
            `Follow @${TRIMMER_SKILL}`,
            'Write the review note to @.lumpcode/lumps/trimmer/explanation.md and make the one removal it describes.',
        ].join('\n'),
    },
    {
        name: 'writer',
        skill: WRITER_SKILL,
        path: WRITER_NOTE,
        task: 'make the one wording change it describes',
        extraReading: [
            '.agents/memory/writing/docs.md',
            '.agents/memory/writing/website.md',
        ],
        prompt: [
            `Follow @${WRITER_SKILL}`,
            'Read @.agents/memory/writing/docs.md and @.agents/memory/writing/website.md before you edit.',
            `Write the review note to @${WRITER_NOTE} and make the one wording change it describes.`,
        ].join('\n'),
    },
];

describe('explanationWorkflow', () => {
    it('builds each note lump prompt and keeps that wiring in the lump config', async () => {
        for (const lump of lumps) {
            const root = tempRoot();
            writeNote(root, lump.path, 'The note.\n');
            const runtime = fakeRuntime([]);
            const workflow = explanationWorkflow({
                skill: lump.skill,
                path: lump.path,
                task: lump.task,
                extraReading: lump.extraReading,
                check: lump.check,
            });
            await workflow(workflowInput(runtime, root));
            expect(runtime.prompts[0], lump.name).toBe(lump.prompt);

            const source = readFileSync(join(lumpsRoot, lump.name, 'config.ts'), 'utf8');
            expect(source, lump.name).toContain(`skill: '${lump.skill}'`);
            expect(source, lump.name).toContain(`task: '${lump.task}'`);
            expect(source, lump.name).toContain('explanationWorkflow(');
            if (lump.check === undefined) {
                expect(source, lump.name).not.toContain('check:');
            } else {
                expect(source, lump.name).toContain(`check: '${lump.check}'`);
            }
        }
    });

    it('returns succeeded false and skips the check when the note is missing', async () => {
        const root = tempRoot();
        const runtime = fakeRuntime([]);
        const workflow = explanationWorkflow({
            skill: POLISHER_SKILL,
            path: POLISHER_NOTE,
            task: 'make the one change it describes',
            check: BUILD_CHECK,
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({
            succeeded: false,
            message: `Missing ${POLISHER_NOTE}.`,
        });
        expect(runtime.calls).toEqual([]);
        expect(runtime.prompts.slice(1)).toEqual([
            `Write ${POLISHER_NOTE}. It is missing.`,
            `Write ${POLISHER_NOTE}. It is missing.`,
        ]);
    });

    it('returns the trimmed note when the check is green', async () => {
        const root = tempRoot();
        writeNote(root, POLISHER_NOTE, '  Polished the parser.\n');
        const runtime = fakeRuntime([]);
        const workflow = explanationWorkflow({
            skill: POLISHER_SKILL,
            path: POLISHER_NOTE,
            task: 'make the one change it describes',
            check: BUILD_CHECK,
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: true, message: 'Polished the parser.' });
        expect(runtime.calls).toEqual([BUILD_CHECK]);
        expect(runtime.prompts).toHaveLength(1);
    });

    it('stays red after two fixes and uses the note-lump fix prompt', async () => {
        const root = tempRoot();
        writeNote(root, POLISHER_NOTE, 'Still red.\n');
        const checks = [
            shellResult(false, 'build failed'),
            shellResult(false, ''),
            shellResult(false, ''),
        ];
        const prompts = [];
        const calls = [];
        const session = {
            command: 'cursor',
            sessionId: 'session',
            async prompt(text) {
                prompts.push(text);
                return agentResult(true, 'ok');
            },
        };
        const runtime = {
            prompts,
            calls,
            agent: {
                async session() {
                    return session;
                },
                async prompt(text) {
                    return session.prompt(text);
                },
            },
            shell: async (command) => {
                calls.push(command);
                return checks.shift() ?? shellResult(false, '');
            },
        };
        const workflow = explanationWorkflow({
            skill: POLISHER_SKILL,
            path: POLISHER_NOTE,
            task: 'make the one change it describes',
            check: BUILD_CHECK,
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: false, message: 'Still red.' });
        expect(calls).toEqual([BUILD_CHECK, BUILD_CHECK, BUILD_CHECK]);
        expect(prompts.slice(1)).toEqual([
            fixPrompt(POLISHER_SKILL, 'build failed'),
            fixPrompt(POLISHER_SKILL, '(no output)'),
        ]);
    });

    it('does not run a check for writer', async () => {
        const root = tempRoot();
        writeNote(root, WRITER_NOTE, 'Clearer headline.\n');
        let shellCalls = 0;
        const runtime = fakeRuntime([]);
        runtime.shell = async () => {
            shellCalls += 1;
            return shellResult(false, 'should not run');
        };
        const workflow = explanationWorkflow({
            skill: WRITER_SKILL,
            path: WRITER_NOTE,
            task: 'make the one wording change it describes',
            extraReading: [
                '.agents/memory/writing/docs.md',
                '.agents/memory/writing/website.md',
            ],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: true, message: 'Clearer headline.' });
        expect(shellCalls).toBe(0);
    });

    it('uses the fallback message when the note is empty', async () => {
        const root = tempRoot();
        writeNote(root, WRITER_NOTE, ' \n');
        const runtime = fakeRuntime([]);
        const workflow = explanationWorkflow({
            skill: WRITER_SKILL,
            path: WRITER_NOTE,
            task: 'make the one wording change it describes',
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({
            succeeded: true,
            message: `See \`${WRITER_NOTE}\`.`,
        });
    });

    it('throws when the first prompt fails and does not run the check', async () => {
        const root = tempRoot();
        writeNote(root, POLISHER_NOTE, 'note');
        const runtime = fakeRuntime([agentResult(false, 'agent failed')]);
        const workflow = explanationWorkflow({
            skill: POLISHER_SKILL,
            path: POLISHER_NOTE,
            task: 'make the one change it describes',
            check: BUILD_CHECK,
        });
        await expect(workflow(workflowInput(runtime, root))).rejects.toThrow(/failed/);
        expect(runtime.calls).toEqual([]);
    });
});

describe('repo lump workflow shape', () => {
    const lumpFiles = walk(lumpsRoot).filter((file) => file.endsWith('.ts'));

    it('keeps steps, prompt config, registerCommands, and Steps imports out of lump configs', () => {
        expect(lumpFiles.length).toBeGreaterThan(0);
        for (const file of lumpFiles) {
            const source = readFileSync(file, 'utf8');
            const label = relative(repoRoot, file);
            expect(source, label).not.toContain('steps:');
            expect(source, label).not.toContain('registerCommands');
            expect(source, label).not.toMatch(/^\s*prompt:/m);
            expect(importedNamesEndingInStep(source), label).toEqual([]);
        }
    });

    it('wraps every lump except ideasToBacklog in defineLump without the template defaults', () => {
        const configs = lumpFiles.filter((file) => file.endsWith('config.ts'));
        const byName = new Map(configs.map((file) => [file.split('/').at(-2), readFileSync(file, 'utf8')]));
        expect(byName.has('ideasToBacklog')).toBe(true);
        for (const [name, source] of byName) {
            expect(source, name).not.toContain("command: 'cursor'");
            expect(source, name).not.toContain('command: "cursor"');
            expect(source, name).not.toContain("model: 'grok-4.7-high'");
            expect(source, name).not.toContain('openPrPostTeardown');
            if (name === 'ideasToBacklog') {
                expect(source, name).toContain('defineConfig(');
                expect(source, name).not.toMatch(/defineLump(?:<[^>]+>)?\(/);
                continue;
            }
            expect(source, name).toMatch(/defineLump(?:<[^>]+>)?\(/);
        }
    });

    it('defines the shared queue helpers only in workerQueue.ts', () => {
        const helpers = walk(join(repoRoot, '.lumpcode'));
        const definitions = [
            'function isUnblockedIdea',
            'function utcDateContextName',
            'function laneTodoDir',
            'BACKLOG_LANES =',
        ];
        for (const file of helpers) {
            if (!file.endsWith('.ts') && !file.endsWith('.mjs')) continue;
            const source = readFileSync(file, 'utf8');
            const label = relative(repoRoot, file);
            for (const definition of definitions) {
                const present = source.includes(definition);
                expect(present, `${label} ${definition}`).toBe(label === '.lumpcode/helpers/workerQueue.ts');
            }
        }
        const ideas = readFileSync(join(lumpsRoot, 'ideasToBacklog', 'config.ts'), 'utf8');
        const launcher = readFileSync(join(lumpsRoot, 'ideasToBacklog', 'launchIdeasCloudAgent.ts'), 'utf8');
        expect(ideas).toContain("from '../../helpers/workerQueue'");
        expect(launcher).toContain("from '../../helpers/workerQueue'");
        expect(launcher).toContain('utcDateContextName');
    });

    it('removes the steps example and the old PR-body helper', () => {
        const gone = [
            join(lumpsRoot, 'presetSmoke', 'testconfig.ts'),
            join(repoRoot, '.lumpcode', 'helpers', 'explanationPrBody.ts'),
        ];
        for (const file of gone) {
            expect(existsSync(file), file).toBe(false);
        }
    });
});

function walk(dir) {
    const files = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.cache') continue;
        const child = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...walk(child));
            continue;
        }
        files.push(child);
    }
    return files;
}

function importedNamesEndingInStep(source) {
    const names = [];
    for (const match of source.matchAll(/import\s+[^;]+;/g)) {
        for (const id of match[0].matchAll(/\b([A-Za-z0-9_]+)\b/g)) {
            const name = id[1];
            if (name === 'import' || name === 'type' || name === 'from' || name === 'as') continue;
            if (/(?:Steps|Step)$/.test(name)) names.push(name);
        }
    }
    return names;
}
