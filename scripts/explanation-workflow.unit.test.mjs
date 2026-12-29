import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { backlogCommitMessage, formatReportCommitMessage } from '../.lumpcode/helpers/commitMessages.ts';
import { reportWorkflow, scratchReportPath } from '../.lumpcode/helpers/reportWorkflow.ts';
import { ALL_UNITS_VALIDATE_COMMAND } from '../.lumpcode/helpers/validateCommands.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lumpsRoot = join(repoRoot, '.lumpcode', 'lumps');
const roots = [];

const BUGHUNTER_SKILL = '.agents/skills/bug-hunter/SKILL.md';
const POLISHER_SKILL = '.agents/skills/polisher/SKILL.md';
const TRIMMER_SKILL = '.agents/skills/trimmer/SKILL.md';
const WRITER_SKILL = '.agents/skills/writer/SKILL.md';

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

function tempRoot() {
    const root = mkdtempSync(join(tmpdir(), 'lump-report-workflow-'));
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (rel.startsWith('..') || rel === '') {
        throw new Error(`refusing to use a path outside os.tmpdir(): ${root}`);
    }
    roots.push(root);
    return root;
}

function writeReport(root, relativePath, text) {
    const file = join(root, relativePath);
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

function fakeRuntime(promptResults, onFirstPrompt) {
    const prompts = [];
    const calls = [];
    const session = {
        command: 'claude-code',
        sessionId: 'session',
        async prompt(text) {
            if (prompts.length === 0 && onFirstPrompt) onFirstPrompt();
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
        name: 'bugHunter',
        skill: BUGHUNTER_SKILL,
        task: 'fix the one bug it describes with a regression test',
        commitType: 'fix',
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
        prompt: [
            `Follow @${BUGHUNTER_SKILL}`,
            `Write the PR report (which will be used as the GitHub PR body, not committed) to @${scratchReportPath('bugHunter')} and fix the one bug it describes with a regression test.`,
            `Start @${scratchReportPath('bugHunter')} with a short H1 heading (\`# <scope>: <summary>\`, <= 72 chars including \`fix(<scope>): \`) — it becomes the git commit subject and PR title.`,
            `If you find nothing meeting the skill's bar outside any pending PRs below, leave the working tree clean (do not edit any files and do not write @${scratchReportPath('bugHunter')}) and stop.`,
        ].join('\n'),
    },
    {
        name: 'polisher',
        skill: POLISHER_SKILL,
        task: 'land the one cohesive structural polish it describes',
        commitType: 'refactor',
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
        prompt: [
            `Follow @${POLISHER_SKILL}`,
            `Write the PR report (which will be used as the GitHub PR body, not committed) to @${scratchReportPath('polisher')} and land the one cohesive structural polish it describes.`,
            `Start @${scratchReportPath('polisher')} with a short H1 heading (\`# <scope>: <summary>\`, <= 72 chars including \`refactor(<scope>): \`) — it becomes the git commit subject and PR title.`,
            `If you find nothing meeting the skill's bar outside any pending PRs below, leave the working tree clean (do not edit any files and do not write @${scratchReportPath('polisher')}) and stop.`,
        ].join('\n'),
    },
    {
        name: 'trimmer',
        skill: TRIMMER_SKILL,
        task: 'land the one cohesive trim it describes',
        commitType: 'refactor',
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
        prompt: [
            `Follow @${TRIMMER_SKILL}`,
            `Write the PR report (which will be used as the GitHub PR body, not committed) to @${scratchReportPath('trimmer')} and land the one cohesive trim it describes.`,
            `Start @${scratchReportPath('trimmer')} with a short H1 heading (\`# <scope>: <summary>\`, <= 72 chars including \`refactor(<scope>): \`) — it becomes the git commit subject and PR title.`,
            `If you find nothing meeting the skill's bar outside any pending PRs below, leave the working tree clean (do not edit any files and do not write @${scratchReportPath('trimmer')}) and stop.`,
        ].join('\n'),
    },
    {
        name: 'writer',
        skill: WRITER_SKILL,
        task: 'land the full page audit and fixes it describes',
        commitType: 'docs',
        extraReading: [
            '.agents/memory/writing/docs.md',
            '.agents/memory/writing/website.md',
        ],
        allowNoChange: true,
        prompt: [
            `Follow @${WRITER_SKILL}`,
            'Read @.agents/memory/writing/docs.md and @.agents/memory/writing/website.md before you edit.',
            `Write the PR report (which will be used as the GitHub PR body, not committed) to @${scratchReportPath('writer')} and land the full page audit and fixes it describes.`,
            `Start @${scratchReportPath('writer')} with a short H1 heading (\`# <scope>: <summary>\`, <= 72 chars including \`docs(<scope>): \`) — it becomes the git commit subject and PR title.`,
            `If you find nothing meeting the skill's bar outside any pending PRs below, leave the working tree clean (do not edit any files and do not write @${scratchReportPath('writer')}) and stop.`,
        ].join('\n'),
    },
];

describe('reportWorkflow', () => {
    it('builds each report lump prompt, keeps that wiring in the lump config, and cleans up the scratch report file', async () => {
        for (const lump of lumps) {
            const root = tempRoot();
            const reportPath = scratchReportPath(lump.name);
            const runtime = fakeRuntime([], () => {
                writeReport(root, reportPath, '# Fix edge case in queue.\n\nThe PR body.\n');
            });
            const workflow = reportWorkflow({
                lumpName: lump.name,
                skill: lump.skill,
                task: lump.task,
                commitType: lump.commitType,
                extraReading: lump.extraReading,
                check: lump.check,
                allowNoChange: lump.allowNoChange,
                loadPendingReports: async () => [],
            });
            const result = await workflow(workflowInput(runtime, root));
            expect(result, lump.name).toEqual({
                succeeded: true,
                message: '# Fix edge case in queue.\n\nThe PR body.',
                commitMessage: `${lump.commitType}: fix edge case in queue`,
            });
            expect(runtime.prompts[0], lump.name).toBe(lump.prompt);
            expect(existsSync(join(root, reportPath)), lump.name).toBe(false);

            const source = readFileSync(join(lumpsRoot, lump.name, 'config.ts'), 'utf8');
            expect(source, lump.name).toContain(`lumpName: '${lump.name}'`);
            expect(source, lump.name).toContain(`skill: '${lump.skill}'`);
            expect(source, lump.name).toContain(`task: '${lump.task}'`);
            expect(source, lump.name).toContain(`commitType: '${lump.commitType}'`);
            expect(source, lump.name).toContain('reportWorkflow(');
            if (lump.check === undefined) {
                expect(source, lump.name).not.toContain('check:');
            } else {
                expect(source, lump.name).toContain('ALL_UNITS_VALIDATE_COMMAND');
            }
        }
    });

    it('injects open PR bodies into the prompt to avoid duplicates', async () => {
        const root = tempRoot();
        const runtime = fakeRuntime([], () => {
            writeReport(root, scratchReportPath('bugHunter'), 'Fixed bug B.\n');
        });
        const workflow = reportWorkflow({
            lumpName: 'bugHunter',
            skill: BUGHUNTER_SKILL,
            task: 'fix the one bug it describes with a regression test',
            allowNoChange: true,
            loadPendingReports: async () => [
                {
                    number: 701,
                    branch: 'lump/bugHunter/ctx-1',
                    title: 'LUMP: bugHunter - ctx-1',
                    body: '# Bug A\nAlready being fixed.',
                },
            ],
        });
        await workflow(workflowInput(runtime, root));
        expect(runtime.prompts[0]).toContain('## Pending review (do not duplicate)');
        expect(runtime.prompts[0]).toContain('### PR #701 (lump/bugHunter/ctx-1): LUMP: bugHunter - ctx-1');
        expect(runtime.prompts[0]).toContain('# Bug A');
    });

    it('returns push: false when allowNoChange is true and the git working tree is clean', async () => {
        const root = tempRoot();
        execFileSync('git', ['init', '-q'], { cwd: root });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
        writeFileSync(join(root, 'README.md'), 'hi\n');
        writeFileSync(join(root, '.gitignore'), '.lumpcode/.cache/\n');
        execFileSync('git', ['add', 'README.md', '.gitignore'], { cwd: root });
        execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });

        const runtime = fakeRuntime([]);
        const workflow = reportWorkflow({
            lumpName: 'bugHunter',
            skill: BUGHUNTER_SKILL,
            task: 'fix the one bug it describes with a regression test',
            check: ALL_UNITS_VALIDATE_COMMAND,
            allowNoChange: true,
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({
            succeeded: true,
            push: false,
            message: 'No qualifying change found; nothing to push.',
        });
        expect(runtime.calls).toEqual([]);
        expect(runtime.prompts).toHaveLength(1);
    });

    it('returns succeeded false and skips the check when the scratch report is missing', async () => {
        const root = tempRoot();
        const reportPath = scratchReportPath('polisher');
        const runtime = fakeRuntime([]);
        const workflow = reportWorkflow({
            lumpName: 'polisher',
            skill: POLISHER_SKILL,
            task: 'make the one change it describes',
            check: ALL_UNITS_VALIDATE_COMMAND,
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({
            succeeded: false,
            message: `Missing PR report at ${reportPath}.`,
        });
        expect(runtime.calls).toEqual([]);
        expect(runtime.prompts.slice(1)).toEqual([
            `Write ${reportPath}. It is missing.`,
            `Write ${reportPath}. It is missing.`,
        ]);
    });

    it('returns the trimmed report when the check is green and removes any stale scratch report before prompting', async () => {
        const root = tempRoot();
        const reportPath = scratchReportPath('polisher');
        writeReport(root, reportPath, 'Stale report.\n');
        const runtime = fakeRuntime([], () => {
            expect(existsSync(join(root, reportPath))).toBe(false);
            writeReport(root, reportPath, '  Polished the parser.\n');
        });
        const workflow = reportWorkflow({
            lumpName: 'polisher',
            skill: POLISHER_SKILL,
            task: 'make the one change it describes',
            check: ALL_UNITS_VALIDATE_COMMAND,
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: true, message: 'Polished the parser.' });
        expect(runtime.calls).toEqual([ALL_UNITS_VALIDATE_COMMAND]);
        expect(runtime.prompts).toHaveLength(1);
        expect(existsSync(join(root, reportPath))).toBe(false);
    });

    it('stays red after two fixes and uses the report-lump fix prompt', async () => {
        const root = tempRoot();
        const checks = [
            shellResult(false, 'build failed'),
            shellResult(false, ''),
            shellResult(false, ''),
        ];
        const runtime = fakeRuntime([], () => {
            writeReport(root, scratchReportPath('polisher'), 'Still red.\n');
        });
        runtime.shell = async (command) => {
            runtime.calls.push(command);
            return checks.shift() ?? shellResult(false, '');
        };
        const workflow = reportWorkflow({
            lumpName: 'polisher',
            skill: POLISHER_SKILL,
            task: 'make the one change it describes',
            check: ALL_UNITS_VALIDATE_COMMAND,
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: false, message: 'Still red.' });
        expect(runtime.calls).toEqual([ALL_UNITS_VALIDATE_COMMAND, ALL_UNITS_VALIDATE_COMMAND, ALL_UNITS_VALIDATE_COMMAND]);
        expect(runtime.prompts.slice(1)).toEqual([
            fixPrompt(POLISHER_SKILL, 'build failed'),
            fixPrompt(POLISHER_SKILL, '(no output)'),
        ]);
    });

    it('does not run a check for writer', async () => {
        const root = tempRoot();
        const runtime = fakeRuntime([], () => {
            writeReport(root, scratchReportPath('writer'), 'Clearer headline.\n');
        });
        let shellCalls = 0;
        runtime.shell = async () => {
            shellCalls += 1;
            return shellResult(false, 'should not run');
        };
        const workflow = reportWorkflow({
            lumpName: 'writer',
            skill: WRITER_SKILL,
            task: 'make the one wording change it describes',
            extraReading: [
                '.agents/memory/writing/docs.md',
                '.agents/memory/writing/website.md',
            ],
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({ succeeded: true, message: 'Clearer headline.' });
        expect(shellCalls).toBe(0);
    });

    it('uses the fallback message when the report is empty', async () => {
        const root = tempRoot();
        const runtime = fakeRuntime([], () => {
            writeReport(root, scratchReportPath('writer'), ' \n');
        });
        const workflow = reportWorkflow({
            lumpName: 'writer',
            skill: WRITER_SKILL,
            task: 'make the one wording change it describes',
            loadPendingReports: async () => [],
        });
        const result = await workflow(workflowInput(runtime, root));
        expect(result).toEqual({
            succeeded: true,
            message: 'No PR report content provided.',
        });
    });

    it('throws when the first prompt fails and cleans up the scratch report', async () => {
        const root = tempRoot();
        const reportPath = scratchReportPath('polisher');
        const runtime = fakeRuntime([agentResult(false, 'agent failed')], () => {
            writeReport(root, reportPath, 'note');
        });
        const workflow = reportWorkflow({
            lumpName: 'polisher',
            skill: POLISHER_SKILL,
            task: 'make the one change it describes',
            check: ALL_UNITS_VALIDATE_COMMAND,
            loadPendingReports: async () => [],
        });
        await expect(workflow(workflowInput(runtime, root))).rejects.toThrow(/failed/);
        expect(runtime.calls).toEqual([]);
        expect(existsSync(join(root, reportPath))).toBe(false);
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

    it('wraps every lump except ideasToBacklog in defineLump without stale overrides', () => {
        const configs = lumpFiles.filter((file) => file.endsWith('config.ts'));
        const byName = new Map(configs.map((file) => [file.split('/').at(-2), readFileSync(file, 'utf8')]));
        expect(byName.has('ideasToBacklog')).toBe(true);
        expect(byName.has('prOrchestrator')).toBe(true);
        for (const [name, source] of byName) {
            expect(source, name).not.toContain("command: 'cursor'");
            expect(source, name).not.toContain('command: "cursor"');
            expect(source, name).not.toContain("model: 'grok-4.7-high'");
            expect(source, name).not.toContain("model: 'grok-4.7-xhigh'");
            expect(source, name).not.toContain("model: 'claude-opus-5-5-high'");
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

    it('removes the old explanation helper and steps example', () => {
        const gone = [
            join(lumpsRoot, 'presetSmoke', 'testconfig.ts'),
            join(repoRoot, '.lumpcode', 'helpers', 'explanationPrBody.ts'),
            join(repoRoot, '.lumpcode', 'helpers', 'explanationWorkflow.ts'),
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

describe('commitMessages', () => {
    it('formats scoped Conventional Commits from report headlines without double-prefixing or breaking acronyms', () => {
        expect(formatReportCommitMessage({
            commitType: 'fix',
            report: '# Adopted orphans counted as running executors\n\n## Bug\n...',
            fallbackSubject: 'bugHunter update',
        })).toBe('fix: adopted orphans counted as running executors');

        expect(formatReportCommitMessage({
            commitType: 'docs',
            report: '# CLI flags: update worker-status defaults.\n',
            fallbackSubject: 'writer update',
        })).toBe('docs(CLI flags): update worker-status defaults');

        expect(formatReportCommitMessage({
            commitType: 'docs',
            report: '# Groups page: clarify pausing and watched branches\n',
            fallbackSubject: 'writer update',
        })).toBe('docs(groups page): clarify pausing and watched branches');

        expect(formatReportCommitMessage({
            commitType: 'docs',
            report: '# groups.md: clarify pausing queued turns\n',
            fallbackSubject: 'writer update',
        })).toBe('docs(groups.md): clarify pausing queued turns');

        expect(formatReportCommitMessage({
            commitType: 'refactor',
            report: '# refactor(cli): already prefixed\n',
            fallbackSubject: 'polisher update',
        })).toBe('refactor(cli): already prefixed');

        expect(formatReportCommitMessage({
            commitType: 'fix',
            report: 'No PR report content provided.',
            fallbackSubject: 'bugHunter update',
        })).toBe('fix: bugHunter update');
    });

    it('keeps long report headlines within 72 chars using clause or word boundaries', () => {
        const clauseTrimmed = formatReportCommitMessage({
            commitType: 'docs',
            report: '# Groups: say what happens to queued turns when you pause a group, and which branches the worker watches\n',
            fallbackSubject: 'writer update',
        });
        expect(clauseTrimmed).toBe('docs(groups): say what happens to queued turns when you pause a group');
        expect(clauseTrimmed.length).toBeLessThanOrEqual(72);

        const wordTrimmed = formatReportCommitMessage({
            commitType: 'docs',
            report: '# Groups page: document every detail about pausing groups and cancelling queued turns in the worker\n',
            fallbackSubject: 'writer update',
        });
        expect(wordTrimmed).toBe('docs(groups page): document every detail about pausing groups and…');
        expect(wordTrimmed.length).toBeLessThanOrEqual(72);
    });

    it('formats stage-aware Conventional Commits for backlog items and umbrella tickets', () => {
        const forBacklog = backlogCommitMessage('feat');
        const makeInput = (name, stage) => ({
            lumpName: 'backlog',
            baseBranch: 'dev',
            lumpVariables: {},
            result: { succeeded: true, push: true },
            context: { name, variables: { BACKLOG_STAGE: stage, TASK_NAME: 'ignored-when-prefixed' } },
        });

        expect(forBacklog(makeInput('my-item_req', 'req'))).toBe('sp(req): specify my-item');
        expect(forBacklog(makeInput('my-item_testPlan', 'testPlan'))).toBe('sp(test): plan tests for my-item');
        expect(forBacklog(makeInput('my-item_testImpl', 'testImpl'))).toBe('test: add tests for my-item');
        expect(forBacklog(makeInput('umbrella-01-core', 'impl'))).toBe('feat: umbrella-01-core');
        expect(forBacklog(makeInput('umbrella', 'completion'))).toBe('chore(backlog): complete umbrella');
    });
});
