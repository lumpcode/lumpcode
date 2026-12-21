import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentCommandFn, CreateAgentInput, JsonObject, Logger, LumpVariables } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpAgentConfig } from '../../types/LumpAgentConfig';
import { openSessionRegistry } from '../sessionRegistry';
import { sessionRegistryPath } from '../workerPaths';
import { createCliAgent } from './main';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ArgvRecord = {
    command: string;
    prompt: string;
    sessionId: string;
    model?: string;
    extraArgs?: string[];
    options?: Partial<JsonObject>;
};

type FakeSessionModule = {
    module: AgentCommandModule;
    created: string[];
    existing: Set<string>;
    existsCalls: Array<{ sessionId: string; workspacePath: string }>;
    deleted: string[];
};

/** A command module that records sessionExists / deleteSession calls; `existing` answers sessionExists. */
function fakeSessionModule(commandName: string): FakeSessionModule {
    const command: AgentCommandFn = async () => ({ executable: 'echo', args: ['ok'] });
    command.commandName = commandName;
    const fake: FakeSessionModule = { module: { command }, created: [], existing: new Set(), existsCalls: [], deleted: [] };
    fake.module = {
        command,
        createSession: async () => {
            const id = `${commandName}-${randomUUID()}`;
            fake.created.push(id);
            return id;
        },
        sessionExists: async (input) => {
            fake.existsCalls.push(input);
            return fake.existing.has(input.sessionId);
        },
        deleteSession: async ({ sessionId }) => {
            fake.deleted.push(sessionId);
        },
    };
    return fake;
}

/** A 0.11 module that still exports setup / teardown (no longer part of AgentCommandModule). */
function withLifecycleExports(mod: AgentCommandModule, exports: Record<string, unknown>): AgentCommandModule {
    return { ...mod, ...exports } as AgentCommandModule;
}

describe('createCliAgent', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'cli-agent-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    function argvPath(): string {
        return join(dir, 'argv.jsonl');
    }

    function fixtureCommand(commandName: string): AgentCommandFn {
        const command: AgentCommandFn = async ({ prompt, sessionId, model, extraArgs, options }) => {
            const record: ArgvRecord = { command: commandName, prompt, sessionId, model, extraArgs, options };
            await appendFile(argvPath(), `${JSON.stringify(record)}\n`);
            return { executable: 'echo', args: ['ok'] };
        };
        command.commandName = commandName;
        return command;
    }

    async function readArgv(): Promise<ArgvRecord[]> {
        const text = await readFile(argvPath(), 'utf8');
        return text.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as ArgvRecord);
    }

    function globalFolder(): string {
        return join(dir, 'global');
    }

    function capturingLogger() {
        const lines: { info: string[]; warn: string[] } = { info: [], warn: [] };
        const logger: Logger = {
            error: () => {},
            warn: (message: string) => { lines.warn.push(message); },
            info: (message: string) => { lines.info.push(message); },
            verbose: () => {},
            child: () => logger,
        };
        return { logger, lines };
    }

    function registry() {
        return openSessionRegistry({ globalConfigFolderPath: globalFolder(), projectName: 'proj', logger: capturingLogger().logger });
    }

    function openAgent(input: {
        catalog: Map<string, AgentCommandModule>;
        agent?: LumpAgentConfig;
        lumpVariables?: LumpVariables;
        workspacePath?: string;
    }) {
        const commandModules = new Map<string, AgentCommandModule>();
        const loaded: string[] = [];
        const context = { name: 'ctx', variables: {} };
        const lumpVariables = input.lumpVariables ?? {};
        const calls: Array<{ commandName: string; sessionId: string }> = [];
        const scopeEnd: Array<() => Promise<void>> = [];
        const { logger, lines } = capturingLogger();
        const workspacePath = input.workspacePath ?? dir;

        const agent = createCliAgent({
            commandModules,
            agent: input.agent,
            globalConfigFolderPath: globalFolder(),
            projectName: 'proj',
            lumpName: 'lump',
            baseBranch: 'main',
            discoveryBranch: 'dev',
            logger,
            loadCommandModule: async (commandName) => {
                loaded.push(commandName);
                const mod = input.catalog.get(commandName);
                if (mod === undefined) {
                    throw new Error(`Command module not found: ${commandName}`);
                }
                commandModules.set(commandName, mod);
                return mod;
            },
        })({
            context,
            lumpVariables,
            projectRoot: dir,
            workspacePath,
            onScopeEnd: (callback) => { scopeEnd.push(callback); },
            runAgentCall: async (call) => {
                const { commandFn, commandName, timeoutMillis: _timeout, label: _label, ...settings } = call;
                calls.push({ commandName, sessionId: call.sessionId });
                await commandFn({
                    context,
                    lumpVariables,
                    projectRoot: dir,
                    workspacePath: dir,
                    options: {},
                    ...settings,
                });
                return { output: 'ok', succeeded: true, exitCode: 0, timedOut: false };
            },
        } satisfies CreateAgentInput);

        async function endScope(): Promise<void> {
            for (const callback of scopeEnd) await callback();
        }

        return { agent, commandModules, loaded, calls, endScope, lines };
    }

    it('opens a session from a tag, from options.command, from a command function, or from the default command', async () => {
        const alpha = fixtureCommand('alpha');
        const beta = fixtureCommand('beta');
        const custom = fixtureCommand('custom');
        let alphaN = 0;
        let betaN = 0;
        const catalog = new Map<string, AgentCommandModule>([
            ['alpha', { command: alpha, createSession: async () => `alpha-${++alphaN}` }],
            ['beta', { command: beta, createSession: async () => `beta-${++betaN}` }],
        ]);
        const { agent, loaded } = openAgent({ catalog, agent: { command: 'alpha' } });

        const byTag = await agent.session('beta');
        const byOption = await agent.session({ command: 'beta' });
        const byFunction = await agent.session(custom);
        const byDefault = await agent.session();

        expect(byTag).toMatchObject({ command: 'beta', sessionId: 'beta-1' });
        expect(byOption).toMatchObject({ command: 'beta', sessionId: 'beta-2' });
        expect(byFunction.command).toBe('custom');
        expect(byFunction.sessionId).toMatch(UUID);
        expect(byDefault).toMatchObject({ command: 'alpha', sessionId: 'alpha-1' });
        expect(loaded).toEqual(['beta', 'alpha']);
    });

    it('rejects a command passed both as the first argument and as options.command', async () => {
        const alpha = fixtureCommand('alpha');
        const { agent, loaded } = openAgent({
            catalog: new Map([['alpha', { command: alpha }]]),
            agent: { command: 'alpha' },
        });

        await expect(agent.session('alpha', { command: 'alpha' })).rejects.toThrow(
            'Pass the command once: as the first argument or as options.command.',
        );
        await expect(agent.session(alpha, { command: alpha })).rejects.toThrow(
            'Pass the command once: as the first argument or as options.command.',
        );
        expect(loaded).toEqual([]);
    });

    it('loads a tag once and calls no module function besides createSession and command', async () => {
        const called: string[] = [];
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            withLifecycleExports(
                { command: fixtureCommand('alpha'), createSession: async () => `created-${called.push('createSession')}` },
                {
                    setup: () => {
                        called.push('setup');
                        return { sessionId: 'from-setup' };
                    },
                    teardown: () => {
                        called.push('teardown');
                    },
                },
            ),
        ]]);
        const { agent, loaded } = openAgent({ catalog, agent: { command: 'alpha' } });

        await agent.session('alpha');
        await agent.session('alpha');
        await agent.prompt('one');

        expect(loaded).toEqual(['alpha']);
        expect(called).toEqual(['createSession', 'createSession', 'createSession']);
        expect((await readArgv()).map((record) => record.sessionId)).toEqual(['created-3']);
    });

    it('creates the agent.prompt() session with createSession on the first prompt, then reuses it', async () => {
        const created: Array<{ lumpVariables: LumpVariables; model?: string; workspacePath: string }> = [];
        const alpha = fixtureCommand('alpha');
        const lumpVariables = { team: 'core' };
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            {
                command: alpha,
                createSession: async (input) => {
                    created.push(input);
                    return `created-${created.length}`;
                },
            },
        ]]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha', model: 'lump-model' }, lumpVariables });

        expect(created).toEqual([]);
        await agent.prompt('one');
        await agent.prompt('two');
        const opened = await agent.session({ model: 'session-model' });

        expect(created).toEqual([
            { lumpVariables, model: 'lump-model', workspacePath: dir },
            { lumpVariables, model: 'session-model', workspacePath: dir },
        ]);
        expect(opened.sessionId).toBe('created-2');
        const argv = await readArgv();
        expect(argv.map((record) => record.sessionId)).toEqual(['created-1', 'created-1']);
        expect(argv.map((record) => record.prompt)).toEqual(['one', 'two']);
    });

    it('creates one agent.prompt() session when the first prompts run concurrently', async () => {
        let created = 0;
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            {
                command: fixtureCommand('alpha'),
                createSession: async () => {
                    created += 1;
                    const id = `created-${created}`;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                    return id;
                },
            },
        ]]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha' } });

        await Promise.all([agent.prompt('one'), agent.prompt('two')]);
        await agent.prompt('three');

        expect(created).toBe(1);
        const argv = await readArgv();
        expect(argv.map((record) => record.sessionId)).toEqual(['created-1', 'created-1', 'created-1']);
    });

    it('retries the agent.prompt() session after createSession fails', async () => {
        let attempts = 0;
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            {
                command: fixtureCommand('alpha'),
                createSession: async () => {
                    attempts += 1;
                    if (attempts === 1) throw new Error('agent CLI not logged in');
                    return `created-${attempts}`;
                },
            },
        ]]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha' } });

        await expect(agent.prompt('one')).rejects.toThrow('agent CLI not logged in');
        await agent.prompt('two');

        const argv = await readArgv();
        expect(argv.map((record) => record.sessionId)).toEqual(['created-2']);
    });

    it('creates exactly one session for agent.session(tag)', async () => {
        let created = 0;
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            { command: fixtureCommand('alpha'), createSession: async () => `created-${++created}` },
        ]]);
        const { agent, calls } = openAgent({ catalog });

        const session = await agent.session('alpha');

        expect(session.sessionId).toBe('created-1');
        expect(created).toBe(1);
        expect(calls).toEqual([]);
    });

    it('gives a preset without createSession a UUID sessionId and still runs it', async () => {
        const alpha = fixtureCommand('alpha');
        const { agent } = openAgent({
            catalog: new Map([['alpha', { command: alpha }]]),
            agent: { command: 'alpha' },
        });

        const session = await agent.session();
        expect(session.sessionId).toMatch(UUID);
        await session.prompt('hi');

        const argv = await readArgv();
        expect(argv).toMatchObject([{ command: 'alpha', prompt: 'hi', sessionId: session.sessionId }]);
    });

    it('gives one session per name and one per anonymous call; agent.prompt() is the default name', async () => {
        let created = 0;
        const catalog = new Map<string, AgentCommandModule>([
            ['alpha', { command: fixtureCommand('alpha'), createSession: async () => `alpha-${++created}` }],
            ['beta', { command: fixtureCommand('beta'), createSession: async () => 'beta-session' }],
        ]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha' } });

        const impl = await agent.session({ name: 'impl' });
        const again = await agent.session('alpha', { name: 'impl', lifespan: 'ephemeral' });
        const anonymousA = await agent.session();
        const anonymousB = await agent.session();
        await agent.prompt('first');
        const byDefaultName = await agent.session({ name: 'default' });
        await byDefaultName.prompt('second');

        expect(again).toBe(impl);
        expect(impl).toMatchObject({ name: 'impl', lifespan: 'ephemeral', resumed: false, command: 'alpha' });
        expect(anonymousA.sessionId).not.toBe(anonymousB.sessionId);
        expect(anonymousA.name).toBeUndefined();
        expect((await readArgv()).map((record) => record.sessionId)).toEqual([byDefaultName.sessionId, byDefaultName.sessionId]);
        await expect(agent.session('beta', { name: 'impl' })).rejects.toThrow(
            'Session "impl" runs alpha; it cannot be opened with beta.',
        );
        await expect(agent.session({ name: 'impl', lifespan: 'context' })).rejects.toThrow(
            "Session \"impl\" is ephemeral; it cannot be opened as 'context'.",
        );
        expect(created).toBe(4);
    });

    it('shares one session between concurrent first calls of a name', async () => {
        let created = 0;
        const catalog = new Map<string, AgentCommandModule>([[
            'alpha',
            {
                command: fixtureCommand('alpha'),
                createSession: async () => {
                    created += 1;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                    return `alpha-${created}`;
                },
            },
        ]]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha' } });

        const [a, b] = await Promise.all([agent.session({ name: 'impl' }), agent.session({ name: 'impl' })]);

        expect(a).toBe(b);
        expect(created).toBe(1);
    });

    it('records every session and deletes only the ephemeral ones at scope end', async () => {
        const fake = fakeSessionModule('alpha');
        const { agent, endScope } = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });

        const anonymous = await agent.session();
        await agent.prompt('hi');
        const writer = await agent.session({ name: 'writer', lifespan: 'context', maxIdleDays: 14 });

        const recorded = await registry().list();
        expect(recorded).toHaveLength(3);
        expect(recorded.find((record) => record.name === 'writer')).toMatchObject({
            sessionId: writer.sessionId,
            lump: 'lump',
            context: 'ctx',
            command: 'alpha',
            loadable: true,
            cwd: dir,
            baseBranch: 'main',
            discoveryBranch: 'dev',
            lifespan: 'context',
            maxIdleDays: 14,
            owner: { pid: process.pid, startId: expect.any(String) },
        });
        const anonymousRecord = recorded.find((record) => record.sessionId === anonymous.sessionId);
        expect(anonymousRecord).toMatchObject({ lifespan: 'ephemeral' });
        expect(anonymousRecord?.name).toBeUndefined();

        await endScope();

        expect((await registry().list()).map((record) => record.sessionId)).toEqual([writer.sessionId]);
        const ephemeralIds = recorded.filter((record) => record.lifespan === 'ephemeral').map((record) => record.sessionId);
        expect([...fake.deleted].sort()).toEqual(ephemeralIds.sort());
    });

    it('records an inline function as not loadable and logs its data as left at scope end', async () => {
        const { agent, endScope, lines } = openAgent({ catalog: new Map() });

        const session = await agent.session(fixtureCommand('inline'));
        expect((await registry().list())[0]).toMatchObject({ sessionId: session.sessionId, command: 'inline', loadable: false });

        await endScope();

        expect(await registry().list()).toEqual([]);
        expect(lines.warn).toEqual([expect.stringContaining('agent data left')]);
    });

    it('gives two scopes of one context their own ephemeral default sessions', async () => {
        const fake = fakeSessionModule('alpha');
        const catalog = new Map([['alpha', fake.module]]);
        const first = openAgent({ catalog, agent: { command: 'alpha' } });
        const second = openAgent({ catalog, agent: { command: 'alpha' } });

        await first.agent.prompt('workflow');
        await second.agent.prompt('followup');
        await second.agent.prompt('followup again');
        await first.agent.prompt('workflow again');

        const ids = first.calls.concat(second.calls).map((call) => call.sessionId);
        expect(ids[0]).not.toBe(ids[2]);
        expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]]);
        expect(await registry().list({ name: 'default' })).toHaveLength(2);

        await first.endScope();
        expect((await registry().list()).map((record) => record.sessionId)).toEqual([ids[2]]);
    });

    describe('context sessions across scopes', () => {
        async function firstRun(fake: FakeSessionModule) {
            const run = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            const writer = await run.agent.session({ name: 'writer', lifespan: 'context' });
            await writer.prompt('implement');
            fake.existing.add(writer.sessionId);
            await run.endScope();
            return writer.sessionId;
        }

        it('resumes the session in the same workspace path', async () => {
            const fake = fakeSessionModule('alpha');
            const firstId = await firstRun(fake);

            const next = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            const writer = await next.agent.session({ name: 'writer', maxIdleDays: 7 });

            expect(writer).toMatchObject({ sessionId: firstId, resumed: true, lifespan: 'context' });
            expect(fake.existsCalls).toEqual([{ sessionId: firstId, workspacePath: dir }]);
            expect((await registry().list())[0]).toMatchObject({ sessionId: firstId, maxIdleDays: 7 });
            await writer.prompt('address the review');
            expect(next.calls.map((call) => call.sessionId)).toEqual([firstId]);
            expect(fake.deleted).toEqual([]);
        });

        it('replaces the session in another workspace path, or when the agent no longer has it', async () => {
            const fake = fakeSessionModule('alpha');
            const firstId = await firstRun(fake);
            const catalog = new Map([['alpha', fake.module]]);

            const elsewhere = openAgent({ catalog, agent: { command: 'alpha' }, workspacePath: join(dir, 'other') });
            const moved = await elsewhere.agent.session({ name: 'writer', lifespan: 'context' });
            expect(moved.sessionId).not.toBe(firstId);
            expect(moved.resumed).toBe(false);
            expect(fake.deleted).toEqual([firstId]);
            expect(elsewhere.lines.info).toEqual([expect.stringContaining('other workspace path')]);

            const lost = openAgent({ catalog, agent: { command: 'alpha' }, workspacePath: join(dir, 'other') });
            const recreated = await lost.agent.session({ name: 'writer', lifespan: 'context' });
            expect(recreated.sessionId).not.toBe(moved.sessionId);
            expect(lost.lines.info).toEqual([expect.stringContaining('session not found by the agent')]);
            expect(fake.deleted).toEqual([firstId, moved.sessionId]);
            expect((await registry().list()).map((record) => record.sessionId)).toEqual([recreated.sessionId]);
        });

        it('keeps a replaced name a context session with its recorded idle limit when the call omits lifespan', async () => {
            const fake = fakeSessionModule('alpha');
            const firstId = await firstRun(fake);
            const catalog = new Map([['alpha', fake.module]]);

            const elsewhere = openAgent({ catalog, agent: { command: 'alpha' }, workspacePath: join(dir, 'other') });
            const moved = await elsewhere.agent.session({ name: 'writer' });
            expect(moved).toMatchObject({ lifespan: 'context', resumed: false });
            expect(moved.sessionId).not.toBe(firstId);
            await elsewhere.endScope();
            expect((await registry().list())).toEqual([
                expect.objectContaining({ sessionId: moved.sessionId, lifespan: 'context', maxIdleDays: 30 }),
            ]);

            const third = openAgent({ catalog, agent: { command: 'alpha' }, workspacePath: join(dir, 'third') });
            const again = await third.agent.session({ name: 'writer', maxIdleDays: 9 });
            expect(again.lifespan).toBe('context');
            expect((await registry().list())).toEqual([
                expect.objectContaining({ sessionId: again.sessionId, lifespan: 'context', maxIdleDays: 9 }),
            ]);
        });

        it('starts over with fresh: true', async () => {
            const fake = fakeSessionModule('alpha');
            const firstId = await firstRun(fake);

            const next = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            const writer = await next.agent.session({ name: 'writer', lifespan: 'context', fresh: true });

            expect(writer.sessionId).not.toBe(firstId);
            expect(writer.resumed).toBe(false);
            expect(fake.existsCalls).toEqual([]);
            expect(fake.deleted).toEqual([firstId]);
            expect((await registry().list()).map((record) => record.sessionId)).toEqual([writer.sessionId]);
        });

        it('fails on another explicit command or lifespan, and replaces one with another default command', async () => {
            const fake = fakeSessionModule('alpha');
            const other = fakeSessionModule('beta');
            const firstId = await firstRun(fake);
            const catalog = new Map([['alpha', fake.module], ['beta', other.module]]);

            const next = openAgent({ catalog, agent: { command: 'alpha' } });
            await expect(next.agent.session('beta', { name: 'writer' })).rejects.toThrow(
                'Session "writer" of ctx runs alpha; it cannot be opened with beta.',
            );
            await expect(next.agent.session({ name: 'writer', lifespan: 'ephemeral' })).rejects.toThrow(
                "Session \"writer\" is context; it cannot be opened as 'ephemeral'.",
            );
            expect((await registry().list())[0]?.sessionId).toBe(firstId);

            const otherDefault = openAgent({ catalog, agent: { command: 'beta' } });
            const writer = await otherDefault.agent.session({ name: 'writer', lifespan: 'context' });
            expect(writer.command).toBe('beta');
            expect(fake.deleted).toEqual([firstId]);
            expect(otherDefault.lines.info).toEqual([expect.stringContaining('other command')]);
        });

        it('continues in a new session when the record was taken, and throws once the name holds another session', async () => {
            const fake = fakeSessionModule('alpha');
            const run = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            const writer = await run.agent.session({ name: 'writer', lifespan: 'context' });
            const firstId = writer.sessionId;

            await registry().take((record) => record.sessionId === firstId);
            await writer.prompt('after the sweep');

            expect(writer.sessionId).not.toBe(firstId);
            expect(fake.created).toContain(writer.sessionId);
            expect(run.calls.map((call) => call.sessionId)).toEqual([writer.sessionId]);
            expect(run.lines.warn).toEqual(['Session "writer" of ctx was deleted; continuing in a new session.']);
            expect((await registry().list())[0]).toMatchObject({
                sessionId: writer.sessionId, name: 'writer', lifespan: 'context', maxIdleDays: 30,
            });

            const newer = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            await newer.agent.session({ name: 'writer', lifespan: 'context', fresh: true });
            await expect(writer.prompt('stale')).rejects.toThrow('Session "writer" of ctx was replaced by a newer one.');
        });

        it('updates lastUsedAt before each prompt of a context session', async () => {
            const fake = fakeSessionModule('alpha');
            const { agent } = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
            const writer = await agent.session({ name: 'writer', lifespan: 'context' });
            const before = (await registry().list())[0]!.lastUsedAt;

            await new Promise((resolve) => setTimeout(resolve, 5));
            await writer.prompt('one');

            expect((await registry().list())[0]!.lastUsedAt > before).toBe(true);
        });
    });

    it('deletes a session with delete(), after which its prompt fails and the name opens a new one', async () => {
        const fake = fakeSessionModule('alpha');
        const { agent, endScope } = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });
        const writer = await agent.session({ name: 'writer', lifespan: 'context' });

        await writer.delete();
        await writer.delete();

        expect(fake.deleted).toEqual([writer.sessionId]);
        expect(await registry().list()).toEqual([]);
        await expect(writer.prompt('again')).rejects.toThrow('Session "writer" was deleted.');
        const next = await agent.session({ name: 'writer' });
        expect(next.sessionId).not.toBe(writer.sessionId);
        await endScope();
        expect(fake.deleted).toEqual([writer.sessionId, next.sessionId]);
    });

    it('logs one warning when the module has no deleteSession', async () => {
        const { agent, lines } = openAgent({
            catalog: new Map([['alpha', { command: fixtureCommand('alpha') }]]),
            agent: { command: 'alpha' },
        });
        const session = await agent.session({ name: 'writer' });

        await session.delete();

        expect(await registry().list()).toEqual([]);
        expect(lines.warn).toEqual([expect.stringMatching(/lump \/ ctx \/ writer \(alpha .+\): agent data left/)]);
    });

    it('rejects the invalid mixes of untyped code', async () => {
        const { agent } = openAgent({
            catalog: new Map([['alpha', { command: fixtureCommand('alpha') }]]),
            agent: { command: 'alpha' },
        });
        const untyped = agent.session as (options: Record<string, unknown>) => Promise<unknown>;

        await expect(untyped({ lifespan: 'context' })).rejects.toThrow('lifespan, maxIdleDays and fresh need a name');
        await expect(untyped({ fresh: true })).rejects.toThrow('lifespan, maxIdleDays and fresh need a name');
        await expect(untyped({ name: '' })).rejects.toThrow('A session name must be a non-empty string.');
        await expect(untyped({ name: 'x', maxIdleDays: 0 })).rejects.toThrow('maxIdleDays must be a positive number');
        await expect(untyped({ name: 'x', maxIdleDays: 3, lifespan: 'ephemeral' })).rejects.toThrow(
            "maxIdleDays applies to 'context' sessions only",
        );
        await expect(untyped({ name: 'x', lifespan: 'global' })).rejects.toThrow("A session lifespan is 'ephemeral' or 'context'");
    });

    it('still runs prompts when the registry has a newer version, and writes nothing', async () => {
        const filePath = sessionRegistryPath({ globalConfigFolderPath: globalFolder(), projectName: 'proj' });
        await mkdir(dirname(filePath), { recursive: true });
        const content = `${JSON.stringify({ version: 2, sessions: [] })}\n`;
        await writeFile(filePath, content);
        const fake = fakeSessionModule('alpha');
        const { agent, endScope, calls } = openAgent({ catalog: new Map([['alpha', fake.module]]), agent: { command: 'alpha' } });

        await agent.prompt('one');
        await (await agent.session({ name: 'writer', lifespan: 'context' })).prompt('two');
        await endScope();

        expect(calls).toHaveLength(2);
        expect(await readFile(filePath, 'utf8')).toBe(content);
    });

    it('gives every call a sessionId, from createSession or a UUID', async () => {
        const catalog = new Map<string, AgentCommandModule>([
            ['alpha', { command: fixtureCommand('alpha'), createSession: async () => 'alpha-session' }],
            ['beta', { command: fixtureCommand('beta'), createSession: async () => 'beta-session' }],
        ]);
        const { agent, calls } = openAgent({ catalog, agent: { command: 'alpha' } });

        await agent.prompt('default');
        await (await agent.session('beta')).prompt('created');
        await (await agent.session(fixtureCommand('custom'))).prompt('uuid');
        await (await agent.session('beta', { name: 'named' })).prompt('named');

        expect(calls.map((call) => call.sessionId)).toEqual([
            'alpha-session',
            'beta-session',
            expect.stringMatching(UUID),
            'beta-session',
        ]);
        expect((await readArgv()).map((record) => record.sessionId)).toEqual(calls.map((call) => call.sessionId));
    });

    it('loads only the commands it uses', async () => {
        const catalog = new Map<string, AgentCommandModule>(['alpha', 'beta', 'gamma'].map((name) => [
            name,
            { command: fixtureCommand(name), createSession: async () => `${name}-session` },
        ]));
        const opened = openAgent({ catalog, agent: { command: 'alpha' } });

        await opened.agent.session('alpha');
        await (await opened.agent.session('beta')).prompt('hi');

        expect(opened.loaded).toEqual(['alpha', 'beta']);
        expect([...opened.commandModules.keys()]).toEqual(['alpha', 'beta']);
    });

    describe('agent call settings', () => {
        it('layers prompt options the lump\'s agent, then session, then call', async () => {
            const { agent } = openAgent({
                catalog: new Map([['alpha', { command: fixtureCommand('alpha'), createSession: async () => 'chat-1' }]]),
                agent: {
                    command: 'alpha',
                    model: 'lump',
                    extraArgs: ['--lump'],
                    options: { permissions: { tier: 'lump' }, outputDetail: 'quiet' },
                },
            });

            const session = await agent.session({
                model: 'session',
                extraArgs: ['--session'],
                options: { permissions: { tier: 'session' } },
            });
            await session.prompt('hi', { model: 'call' });

            expect(await readArgv()).toEqual([{
                command: 'alpha',
                prompt: 'hi',
                sessionId: 'chat-1',
                model: 'call',
                extraArgs: ['--session'],
                options: { permissions: { tier: 'session' }, outputDetail: 'quiet' },
            }]);
        });

        it('keeps agent.options.permissions when a call sets only outputDetail', async () => {
            const { agent } = openAgent({
                catalog: new Map([['alpha', { command: fixtureCommand('alpha') }]]),
                agent: { command: 'alpha', options: { permissions: { mode: 'plan' } } },
            });

            await agent.prompt('hi', { options: { outputDetail: 'loud' } });

            const [record] = await readArgv();
            expect(record?.options).toEqual({ permissions: { mode: 'plan' }, outputDetail: 'loud' });
        });

        it('gives the lump\'s agent.model to createSession for agent.prompt() and agent.session()', async () => {
            const created: Array<string | undefined> = [];
            const { agent } = openAgent({
                catalog: new Map([['alpha', {
                    command: fixtureCommand('alpha'),
                    createSession: async (input) => {
                        created.push(input.model);
                        return `chat-${created.length}`;
                    },
                }]]),
                agent: { command: 'alpha', model: 'lump-model', extraArgs: ['--lump'] },
            });

            await agent.prompt('default');
            await agent.session('alpha');
            await agent.session({ model: 'session-model' });

            expect(created).toEqual(['lump-model', 'lump-model', 'session-model']);
            expect(await readArgv()).toEqual([{
                command: 'alpha',
                prompt: 'default',
                sessionId: 'chat-1',
                model: 'lump-model',
                extraArgs: ['--lump'],
                options: {},
            }]);
        });

        it('guard: the preset keys of lumpVariables reach no call setting and no createSession', async () => {
            const lumpVariables = {
                model: 'x',
                extraArgs: ['--x'],
                agentPermissions: { mode: 'x' },
                outputDetail: 'loud',
            };
            const snapshot = structuredClone(lumpVariables);
            const created: Array<{ lumpVariables: LumpVariables; model?: string }> = [];
            const { agent } = openAgent({
                catalog: new Map([['alpha', {
                    command: fixtureCommand('alpha'),
                    createSession: async (input) => {
                        created.push({ lumpVariables: input.lumpVariables, model: input.model });
                        return 'chat-1';
                    },
                }]]),
                agent: { command: 'alpha' },
                lumpVariables,
            });

            await agent.prompt('one');
            await (await agent.session()).prompt('two');

            const argv = await readArgv();
            expect(argv).toHaveLength(2);
            for (const record of argv) {
                expect(record.model).toBeUndefined();
                expect(record.extraArgs).toBeUndefined();
                expect(record.options).toEqual({});
            }
            expect(created.map((input) => input.model)).toEqual([undefined, undefined]);
            // Still the author's data, passed through as it is.
            expect(created.map((input) => input.lumpVariables)).toEqual([snapshot, snapshot]);
            expect(lumpVariables).toEqual(snapshot);
        });

        it('throws the no-default-command error when the lump\'s agent has no command and none is passed', async () => {
            const { agent } = openAgent({ catalog: new Map(), agent: { model: 'lump-model' } });

            await expect(agent.prompt('hi')).rejects.toThrow(
                'Pass a command function or module. There is no default command for this workflow.',
            );
            await expect(agent.session()).rejects.toThrow(/There is no default command for this workflow/);
        });

        it('opens a session from a { command } module object', async () => {
            const module: AgentCommandModule = { command: fixtureCommand('modular') };
            const { agent, loaded } = openAgent({ catalog: new Map() });

            const byArg = await agent.session(module, { model: 'session' });
            const byOption = await agent.session({ command: module });
            await byArg.prompt('by-arg');
            await byOption.prompt('by-option');

            expect(byArg.command).toBe('modular');
            expect(byArg.sessionId).toMatch(UUID);
            expect(byOption.command).toBe('modular');
            expect(loaded).toEqual([]);
            expect(await readArgv()).toMatchObject([
                { command: 'modular', prompt: 'by-arg', sessionId: byArg.sessionId, model: 'session' },
                { command: 'modular', prompt: 'by-option', sessionId: byOption.sessionId },
            ]);
        });

        it('creates the sessions of a module object with its createSession', async () => {
            const created: Array<{ model?: string }> = [];
            const module: AgentCommandModule = {
                command: fixtureCommand('modular'),
                createSession: async (input) => {
                    created.push({ model: input.model });
                    return `modular-${created.length}`;
                },
            };
            const { agent } = openAgent({ catalog: new Map() });

            const byArg = await agent.session(module, { model: 'session' });
            const byOption = await agent.session({ command: module });
            await byArg.prompt('by-arg');

            expect(byArg).toMatchObject({ command: 'modular', sessionId: 'modular-1' });
            expect(byOption).toMatchObject({ command: 'modular', sessionId: 'modular-2' });
            expect(created).toEqual([{ model: 'session' }, { model: undefined }]);
            expect(await readArgv()).toMatchObject([{ prompt: 'by-arg', sessionId: 'modular-1' }]);
        });

        it('creates the agent.prompt() session of a default module object with its createSession', async () => {
            let created = 0;
            const module: AgentCommandModule = {
                command: fixtureCommand('modular'),
                createSession: async () => `modular-${++created}`,
            };
            const { agent } = openAgent({ catalog: new Map(), agent: { command: module } });

            await agent.prompt('one');
            await agent.prompt('two');

            expect(created).toBe(1);
            expect((await readArgv()).map((record) => record.sessionId)).toEqual(['modular-1', 'modular-1']);
        });

        it('fails on the first use of a module object that exports setup, naming createSession', async () => {
            let setups = 0;
            const module = withLifecycleExports({ command: fixtureCommand('modular') }, {
                setup: () => {
                    setups += 1;
                    return { sessionId: 'from-setup' };
                },
            });
            const { agent, calls } = openAgent({ catalog: new Map(), agent: { command: module } });

            await expect(agent.session(module)).rejects.toThrow(
                "Command module 'modular' exports setup, removed in 0.12.0: createSession alone creates sessions.",
            );
            await expect(agent.prompt('hi')).rejects.toThrow(/createSession alone creates sessions/);
            expect(setups).toBe(0);
            expect(calls).toEqual([]);
        });
    });
});
