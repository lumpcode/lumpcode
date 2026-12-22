import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import * as antigravity from './antigravity.js';
import * as claudeCode from './claude-code.js';
import * as codex from './codex.js';
import * as copilot from './copilot.js';
import * as deepseekHarness from './deepseek-harness.js';
import * as grok from './grok.js';
import * as opencode from './opencode.js';
import { projectKey } from './utils/dshSession.js';
import { rejectCommandLifecycleExports } from '../../utils/rejectCommandLifecycleExports';

vi.mock('./utils/createAntigravitySession.js', () => ({
    createAntigravitySession: async () => 'antigravity-chat',
}));
vi.mock('./utils/createCodexSession.js', () => ({
    createCodexSession: async () => 'codex-chat',
}));

vi.mock('./utils/createDshSession.js', () => ({
    createDshSession: async () => 'session-dsh-chat',
}));

vi.mock('./utils/createOpenCodeSession.js', () => ({
    createOpenCodeSession: async () => 'opencode-chat',
}));

const prompt = 'do the work';
const givenSession = 'given-session';
const workspacePath = '/workspace';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Settings = { model?: string; extraArgs?: string[]; options?: Record<string, unknown> };

const full = { model: 'm1', extraArgs: ['--extra'] };

const presets = [
    {
        name: 'grok',
        mod: grok,
        executable: 'grok',
        createdId: UUID,
        args(id: string) {
            return [
                '--no-auto-update', '-p', prompt, '--output-format', 'streaming-json',
                '--always-approve', '--cwd', workspacePath, '--session-id', id,
            ];
        },
        permissions: { sandbox: 'strict', allowedTools: ['Read'] },
        full(id: string) {
            return {
                executable: 'grok',
                args: [
                    '--no-auto-update', '-p', prompt, '--output-format', 'streaming-json',
                    '--always-approve', '--cwd', workspacePath, '--session-id', id,
                    '--model', 'm1', '--sandbox', 'strict', '--allowedTools', 'Read', '--extra',
                ],
            };
        },
    },
    {
        name: 'copilot',
        mod: copilot,
        executable: 'copilot',
        createdId: UUID,
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'json', '--no-ask-user', '--allow-all-tools',
                '--deny-tool=shell(git commit)', '--deny-tool=shell(git push)',
                '--model', 'auto', '--session-id', id,
            ];
        },
        permissions: { writablePaths: ['src/**'], denyShell: ['shell(rm)'] },
        full(id: string) {
            return {
                executable: 'copilot',
                args: [
                    '-p', prompt, '--output-format', 'json', '--no-ask-user',
                    '--allow-tool=read', '--allow-tool=write(src/**)', '--allow-tool=shell(*)',
                    '--deny-tool=shell(git commit)', '--deny-tool=shell(git push)', '--deny-tool=shell(rm)',
                    '--model', 'm1', '--session-id', id, '--extra',
                ],
            };
        },
    },
    {
        name: 'claude-code',
        mod: claudeCode,
        executable: 'claude',
        createdId: UUID,
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'stream-json', '--verbose',
                '--session-id', id, '--permission-mode', 'acceptEdits',
                '--disallowedTools', 'Bash(git commit *)', '--disallowedTools', 'Bash(git push *)',
            ];
        },
        permissions: { permissionMode: 'plan', allowedTools: ['Read'] },
        full(id: string) {
            return {
                executable: 'claude',
                args: [
                    '-p', prompt, '--output-format', 'stream-json', '--verbose',
                    '--session-id', id, '--permission-mode', 'plan', '--model', 'm1',
                    '--disallowedTools', 'Bash(git commit *)', '--disallowedTools', 'Bash(git push *)',
                    '--allowedTools', 'Read', '--extra',
                ],
            };
        },
    },
    {
        name: 'opencode',
        mod: opencode,
        executable: 'opencode',
        createdId: 'opencode-chat',
        args(id: string) {
            return ['run', '--format', 'json', prompt, '-s', id, '--auto'];
        },
        permissions: { agent: 'build' },
        full(id: string) {
            return {
                executable: 'opencode',
                args: ['run', '--format', 'json', prompt, '-s', id, '-m', 'm1', '--auto', '--agent', 'build', '--extra'],
            };
        },
    },
    {
        name: 'codex',
        mod: codex,
        executable: 'codex',
        createdId: 'codex-chat',
        args(id: string) {
            return ['exec', '--json', '--sandbox', 'workspace-write', 'resume', id, prompt];
        },
        permissions: { sandbox: 'read-only' },
        full(id: string) {
            return {
                executable: 'codex',
                args: [
                    'exec', '--json', '--sandbox', 'read-only', '--model', 'm1', '--extra',
                    'resume', id, prompt,
                ],
            };
        },
    },
    {
        name: 'antigravity',
        mod: antigravity,
        executable: 'agy',
        createdId: 'antigravity-chat',
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'stream-json', '--conversation', id,
                '--mode', 'accept-edits', '--sandbox',
                '--settings', '{"toolPermission":"proceed-in-sandbox","permissions":{"deny":["command(git commit)","command(git push)"]}}',
            ];
        },
        permissions: { mode: 'plan', deny: ['write_file(.env)'] },
        full(id: string) {
            return {
                executable: 'agy',
                args: [
                    '-p', prompt, '--output-format', 'stream-json', '--conversation', id,
                    '--mode', 'plan', '--model', 'm1', '--sandbox',
                    '--settings', '{"toolPermission":"proceed-in-sandbox","permissions":{"deny":["command(git commit)","command(git push)","write_file(.env)"]}}',
                    '--extra',
                ],
            };
        },
    },
    {
        name: 'deepseek-harness',
        mod: deepseekHarness,
        executable: 'dsh',
        createdId: 'session-dsh-chat',
        args(id: string) {
            return [
                'headless', '--json', '--session-id', id,
                '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--', prompt,
            ];
        },
        permissions: { permissionMode: 'danger-full-access', approvalPolicy: 'ask', addDirs: ['/repo/.git', ''] },
        full(id: string) {
            // `model` is owned by the dsh profile: never passed.
            return {
                executable: 'dsh',
                args: [
                    'headless', '--json', '--session-id', id,
                    '--permission-mode', 'danger-full-access', '--approval-policy', 'ask',
                    '--add-dir', '/repo/.git', '--extra', '--', prompt,
                ],
            };
        },
    },
] as const;

type Preset = (typeof presets)[number];

function callCommand(preset: Preset, input: Settings & { sessionId: string; prompt?: string }) {
    return preset.mod.command({
        prompt: input.prompt ?? prompt,
        sessionId: input.sessionId,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.extraArgs !== undefined ? { extraArgs: input.extraArgs } : {}),
        options: input.options ?? {},
        context: { name: 'ctx', variables: {} },
        lumpVariables: {},
        workspacePath,
        projectRoot: '/project',
    });
}

describe('preset command sessions', () => {
    it.each(presets)('$name uses the given sessionId as the chat id', async (preset) => {
        const result = await callCommand(preset, { sessionId: givenSession });
        expect(result).toEqual({
            executable: preset.executable,
            args: preset.args(givenSession),
        });
    });

    it.each(presets)('$name createSession returns a new chat id', async (preset) => {
        const createSession = (preset.mod as { createSession?: (input: {
            lumpVariables: object;
            model?: string;
            workspacePath: string;
        }) => Promise<string> }).createSession;
        expect(createSession).toEqual(expect.any(Function));
        const id = await createSession!({
            lumpVariables: {},
            model: 'auto',
            workspacePath,
        });
        if (preset.createdId instanceof RegExp) {
            expect(id).toMatch(preset.createdId);
        } else {
            expect(id).toBe(preset.createdId);
        }
    });
});

describe('preset command input', () => {
    it.each(presets)('$name builds today\'s descriptor from sessionId, model, extraArgs and options', async (preset) => {
        const result = await callCommand(preset, {
            sessionId: givenSession,
            ...full,
            options: { permissions: preset.permissions, outputDetail: 'quiet' },
        });
        expect(result).toEqual(preset.full(givenSession));
    });

    it.each(presets)('$name reads model, extraArgs and permissions from its input, not lumpVariables', async (preset) => {
        const result = await preset.mod.command({
            prompt,
            sessionId: givenSession,
            options: {},
            context: { name: 'ctx', variables: {} },
            lumpVariables: { model: 'lump-model', extraArgs: ['--lump'], agentPermissions: preset.permissions },
            workspacePath,
            projectRoot: '/project',
        });
        expect(result).toEqual({
            executable: preset.executable,
            args: preset.args(givenSession),
        });
    });

    it.each(presets)('$name returns null for a whitespace-only prompt', async (preset) => {
        expect(await callCommand(preset, { sessionId: givenSession, prompt: '  \n ' })).toBeNull();
    });
});

describe('preset command modules', () => {
    it.each(presets)('$name passes the setup / teardown export check and exports createSession', (preset) => {
        expect(rejectCommandLifecycleExports({ module: preset.mod, name: preset.name })).toEqual({
            success: true,
            data: undefined,
        });
        expect(preset.mod).toMatchObject({ command: expect.any(Function), createSession: expect.any(Function) });
    });
});

describe('claude-code session exports', () => {
    it('finds a written session, deletes it with its folder, and resolves for an unknown id', async () => {
        const configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        try {
            const sessionId = '5b6a2f0e-2222-4c2d-9e3f-000000000001';
            const projectDir = join(configDir, 'projects', '-workspace');
            await mkdir(join(projectDir, sessionId), { recursive: true });
            await writeFile(join(projectDir, `${sessionId}.jsonl`), '{}\n');
            await writeFile(join(projectDir, 'other.jsonl'), '{}\n');
            const ref = { sessionId, workspacePath };

            expect(await claudeCode.sessionExists(ref)).toBe(true);
            await claudeCode.deleteSession(ref);
            expect(await claudeCode.sessionExists(ref)).toBe(false);
            expect(await readdir(projectDir)).toEqual(['other.jsonl']);

            await expect(claudeCode.deleteSession({ sessionId: 'unknown-id', workspacePath })).resolves.toBeUndefined();
        } finally {
            vi.unstubAllEnvs();
            await rm(configDir, { recursive: true, force: true });
        }
    });
});

/**
 * One fake for `codex`, `opencode` and `agy`, first on PATH: it appends its arguments to `calls.log`,
 * keeps OpenCode / agy sessions as lines of `ids`, removes Codex rollout files from CODEX_HOME, and
 * fails with `boom` when FAKE_FAIL is set. FAKE_OPENCODE_2 refuses the 1.x `opencode export <id>`. agy lists nothing outside FAKE_SCOPE (a folder) when it is
 * set, and its clean keeps every id when FAKE_KEEP is set (a conversation open in another process).
 */
const FAKE_AGENT = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_DIR;
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify([name, ...args]) + '\\n');
if (process.env.FAKE_FAIL) { process.stderr.write('boom'); process.exit(2); }
const idsFile = path.join(dir, 'ids');
const ids = fs.existsSync(idsFile) ? fs.readFileSync(idsFile, 'utf8').split('\\n').filter(Boolean) : [];
const save = (list) => fs.writeFileSync(idsFile, list.join('\\n'));
const id = args[args.length - 1];
if (name === 'codex') {
    const sessions = path.join(process.env.CODEX_HOME, 'sessions');
    const files = fs.readdirSync(sessions, { recursive: true }).filter((f) => String(f).endsWith('-' + id + '.jsonl'));
    if (files.length === 0) { process.stderr.write("Error: No active or archived session found matching '" + id + "'."); process.exit(1); }
    for (const f of files) fs.rmSync(path.join(sessions, String(f)));
} else if (name === 'opencode') {
    if (process.env.FAKE_OPENCODE_2 && args[0] === 'export') { process.stderr.write('ERROR\\n  Unexpected positional argument: "' + id + '"'); process.exit(1); }
    if (!ids.includes(id)) { process.stderr.write('Error: Session not found: ' + id); process.exit(1); }
    if (args[1] === 'delete') save(ids.filter((i) => i !== id));
    else process.stdout.write(JSON.stringify({ info: { id } }));
} else if (name === 'agy') {
    const inScope = !process.env.FAKE_SCOPE || (fs.existsSync(process.env.FAKE_SCOPE) && fs.realpathSync(process.cwd()) === fs.realpathSync(process.env.FAKE_SCOPE));
    if (args[1] === 'list') process.stdout.write(['ID  SIZE  MODIFIED  STATUS  TITLE', ...(inScope ? ids : []).map((i) => i + '  1 KB  1m ago  idle  title')].join('\\n') + '\\n');
    else if (!process.env.FAKE_KEEP) save(ids.filter((i) => i !== id));
}
`;

type SessionModule = {
    sessionExists: (input: { sessionId: string; workspacePath: string }) => Promise<boolean>;
    deleteSession: (input: { sessionId: string; workspacePath: string }) => Promise<void>;
};

async function withFakeAgents(run: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), 'fake-agents-'));
    try {
        const bin = join(dir, 'bin');
        await mkdir(bin);
        for (const name of ['codex', 'opencode', 'agy']) {
            await writeFile(join(bin, name), FAKE_AGENT);
            await chmod(join(bin, name), 0o755);
        }
        vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
        vi.stubEnv('FAKE_DIR', dir);
        vi.stubEnv('FAKE_FAIL', '');
        vi.stubEnv('FAKE_SCOPE', '');
        vi.stubEnv('FAKE_OPENCODE_2', '');
        vi.stubEnv('FAKE_KEEP', '');
        await mkdir(join(dir, 'workspace'));
        await run(dir);
    } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
    }
}

async function calls(dir: string): Promise<string[][]> {
    const log = await readFile(join(dir, 'calls.log'), 'utf8').catch(() => '');
    return log.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const ref = (sessionId: string) => ({ sessionId, workspacePath });

describe('file-based session exports', () => {
    const cases = [
        {
            name: 'grok',
            mod: grok as SessionModule,
            env: 'GROK_HOME',
            async write(home: string, id: string) {
                await mkdir(join(home, 'sessions', '%2Fworkspace', id), { recursive: true });
                await mkdir(join(home, 'agent-host', 'sessions', id), { recursive: true });
                await mkdir(join(home, 'sessions', '%2Fworkspace', 'other'), { recursive: true });
            },
            left: ['sessions/%2Fworkspace/other'],
        },
        {
            name: 'copilot',
            mod: copilot as SessionModule,
            env: 'COPILOT_HOME',
            async write(home: string, id: string) {
                await mkdir(join(home, 'session-state', id), { recursive: true });
                await writeFile(join(home, 'session-state', id, 'events.jsonl'), '{}\n');
                await mkdir(join(home, 'session-state', 'other'), { recursive: true });
            },
            left: ['session-state/other'],
        },
    ];

    it.each(cases)('$name finds a session in its home, deletes it, and resolves for an unknown id', async ({ mod, env, write, left }) => {
        const home = await mkdtemp(join(tmpdir(), 'agent-home-'));
        vi.stubEnv(env, home);
        try {
            const id = '5b6a2f0e-2222-4c2d-9e3f-000000000003';
            await write(home, id);
            expect(await mod.sessionExists(ref(id))).toBe(true);
            await mod.deleteSession(ref(id));
            expect(await mod.sessionExists(ref(id))).toBe(false);
            const remaining = await readdir(home, { recursive: true });
            for (const path of left) expect(remaining).toContain(path);
            expect(remaining.some((path) => path.includes(id))).toBe(false);
            expect(await mod.sessionExists(ref('unknown-id'))).toBe(false);
            await expect(mod.deleteSession(ref('unknown-id'))).resolves.toBeUndefined();
        } finally {
            vi.unstubAllEnvs();
            await rm(home, { recursive: true, force: true });
        }
    });
});

describe('codex session exports', () => {
    const id = '5b6a2f0e-2222-4c2d-9e3f-000000000004';

    async function writeRollout(dir: string) {
        const home = join(dir, 'codex-home');
        const day = join(home, 'sessions', '2026', '12', '21');
        await mkdir(day, { recursive: true });
        await writeFile(join(day, `rollout-2026-12-21T06-00-00-${id}.jsonl`), '{}\n');
        vi.stubEnv('CODEX_HOME', home);
    }

    it('finds a rollout file, deletes it with codex delete --force, and resolves for an unknown id', () => withFakeAgents(async (dir) => {
        await writeRollout(dir);
        expect(await codex.sessionExists(ref(id))).toBe(true);
        await codex.deleteSession(ref(id));
        expect(await codex.sessionExists(ref(id))).toBe(false);
        expect(await calls(dir)).toEqual([['codex', 'delete', '--force', id]]);

        await expect(codex.deleteSession(ref('unknown-id'))).resolves.toBeUndefined();
        expect(await calls(dir)).toHaveLength(1);
    }));

    it('throws when codex delete fails', () => withFakeAgents(async (dir) => {
        await writeRollout(dir);
        vi.stubEnv('FAKE_FAIL', '1');
        await expect(codex.deleteSession(ref(id))).rejects.toThrow(/boom/);
        expect(await codex.sessionExists(ref(id))).toBe(true);
    }));
});

describe.each([
    {
        name: 'opencode',
        mod: opencode as SessionModule,
        id: 'ses_abc',
        existsCall: (id: string) => ['opencode', 'export', id],
        deleteCalls: (id: string) => [['opencode', 'export', id], ['opencode', 'session', 'delete', id], ['opencode', 'export', id]],
    },
    {
        name: 'antigravity',
        mod: antigravity as SessionModule,
        id: '0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08',
        existsCall: () => ['agy', 'conversations', 'list', '--limit', '0'],
        deleteCalls: (id: string) => [
            ['agy', 'conversations', 'list', '--limit', '0'],
            ['agy', 'conversations', 'list', '--limit', '0'],
            ['agy', 'conversations', 'clean', '--yes', id],
            ['agy', 'conversations', 'list', '--limit', '0'],
            ['agy', 'conversations', 'list', '--limit', '0'],
        ],
    },
])('$name session exports', ({ mod, id, existsCall, deleteCalls }) => {
    it('finds a session through the CLI, deletes it, and resolves for an unknown id', () => withFakeAgents(async (dir) => {
        const ref = (sessionId: string) => ({ sessionId, workspacePath: join(dir, 'workspace') });
        await writeFile(join(dir, 'ids'), `${id}\nother-id`);
        expect(await mod.sessionExists(ref(id))).toBe(true);
        await mod.deleteSession(ref(id));
        expect(await mod.sessionExists(ref(id))).toBe(false);
        expect(await calls(dir)).toEqual(deleteCalls(id));
        expect(await readFile(join(dir, 'ids'), 'utf8')).toBe('other-id');

        expect(await mod.sessionExists(ref(id.slice(0, 6)))).toBe(false);
        await expect(mod.deleteSession(ref('unknown-id'))).resolves.toBeUndefined();
    }));

    it('throws when the CLI fails', () => withFakeAgents(async (dir) => {
        const ref = (sessionId: string) => ({ sessionId, workspacePath: join(dir, 'workspace') });
        vi.stubEnv('FAKE_FAIL', '1');
        await expect(mod.sessionExists(ref(id))).rejects.toThrow(/boom/);
        await expect(mod.deleteSession(ref(id))).rejects.toThrow(/boom/);
        expect((await calls(dir))[0]).toEqual(existsCall(id));
    }));
});

describe('opencode 2.x session exports', () => {
    it('falls back to opencode session export', () => withFakeAgents(async (dir) => {
        vi.stubEnv('FAKE_OPENCODE_2', '1');
        await writeFile(join(dir, 'ids'), 'ses_abc');
        expect(await opencode.sessionExists({ sessionId: 'ses_abc' })).toBe(true);
        expect(await calls(dir)).toEqual([['opencode', 'export', 'ses_abc'], ['opencode', 'session', 'export', 'ses_abc']]);
        await opencode.deleteSession({ sessionId: 'ses_abc' });
        expect(await opencode.sessionExists({ sessionId: 'ses_abc' })).toBe(false);
    }));
});

describe('antigravity conversations scoped to their workspace', () => {
    const id = '0f6f107f-c720-4c9a-8e12-7d4b1f9a2c09';

    it('lists and cleans from the workspace, and finds the session again once it is recreated at the same path', () => withFakeAgents(async (dir) => {
        const workspace = join(dir, 'workspace');
        await writeFile(join(dir, 'ids'), id);
        vi.stubEnv('FAKE_SCOPE', workspace);
        expect(await antigravity.sessionExists({ sessionId: id, workspacePath: workspace })).toBe(true);
        await rm(workspace, { recursive: true });
        await mkdir(workspace);
        expect(await antigravity.sessionExists({ sessionId: id, workspacePath: workspace })).toBe(true);
        await antigravity.deleteSession({ sessionId: id, workspacePath: workspace });
        expect(await readFile(join(dir, 'ids'), 'utf8')).toBe('');
    }));

    it('throws, rather than reporting the data deleted, when the workspace is gone and the id is not listed', () => withFakeAgents(async (dir) => {
        const workspace = join(dir, 'workspace');
        await writeFile(join(dir, 'ids'), id);
        vi.stubEnv('FAKE_SCOPE', workspace);
        await rm(workspace, { recursive: true });
        await expect(antigravity.deleteSession({ sessionId: id, workspacePath: workspace })).rejects.toThrow(/removed workspace/);
        expect(await readFile(join(dir, 'ids'), 'utf8')).toBe(id);
    }));

    it('deletes from the current folder when the workspace is gone and agy still lists the id there', () => withFakeAgents(async (dir) => {
        const workspace = join(dir, 'workspace');
        await writeFile(join(dir, 'ids'), id);
        await rm(workspace, { recursive: true });
        await antigravity.deleteSession({ sessionId: id, workspacePath: workspace });
        expect(await readFile(join(dir, 'ids'), 'utf8')).toBe('');
    }));

    it('throws when clean leaves the conversation listed (open in another process)', () => withFakeAgents(async (dir) => {
        const workspace = join(dir, 'workspace');
        await writeFile(join(dir, 'ids'), id);
        vi.stubEnv('FAKE_KEEP', '1');
        await expect(antigravity.deleteSession({ sessionId: id, workspacePath: workspace })).rejects.toThrow(/still listed/);
    }));
});

describe('deepseek-harness session exports', () => {
    it('finds a session by its realpath\'d workspace, deletes only it, and resolves for an unknown id', async () => {
        const root = await mkdtemp(join(tmpdir(), 'dsh-preset-'));
        const home = join(root, 'home');
        vi.stubEnv('DSH_HOME', home);
        try {
            const workspace = join(root, 'work space');
            await mkdir(workspace);
            const id = 'session-5b6a2f0e-2222-4c2d-9e3f-000000000005';
            const real = await realpath(workspace);
            const projectDir = join(home, 'sessions', projectKey(real));
            await mkdir(join(projectDir, id), { recursive: true });
            await writeFile(join(projectDir, id, 'session.v2.jsonl'), '{}\n');
            await mkdir(join(projectDir, 'session-other'), { recursive: true });
            await writeFile(join(projectDir, 'session-other', 'session.jsonl'), '{}\n');
            const ref = { sessionId: id, workspacePath: workspace };

            expect(await deepseekHarness.sessionExists(ref)).toBe(true);
            await deepseekHarness.deleteSession(ref);
            expect(await deepseekHarness.sessionExists(ref)).toBe(false);
            expect(await readdir(projectDir)).toEqual(['session-other']);
            await expect(deepseekHarness.deleteSession({ sessionId: 'unknown-id', workspacePath: workspace })).resolves.toBeUndefined();
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    });
});
