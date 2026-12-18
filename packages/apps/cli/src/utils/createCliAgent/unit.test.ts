import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentCommandFn, CreateAgentInput, JsonObject, LumpVariables } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpAgentConfig } from '../../types/LumpAgentConfig';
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

    function openAgent(input: {
        catalog: Map<string, AgentCommandModule>;
        agent?: LumpAgentConfig;
        lumpVariables?: LumpVariables;
    }) {
        const commandModules = new Map<string, AgentCommandModule>();
        const loaded: string[] = [];
        const context = { name: 'ctx', variables: {} };
        const lumpVariables = input.lumpVariables ?? {};
        const calls: Array<{ commandName: string; sessionId: string }> = [];

        const agent = createCliAgent({
            commandModules,
            agent: input.agent,
            // agent-config: delete this line in the impl stage (createCliAgent reads agent.command).
            defaultCommand: input.agent?.command,
            loadCommandModule: async (commandName) => {
                loaded.push(commandName);
                const mod = input.catalog.get(commandName);
                if (mod === undefined) {
                    throw new Error(`Command module not found: ${commandName}`);
                }
                commandModules.set(commandName, mod);
                return mod;
            },
        } as Parameters<typeof createCliAgent>[0])({
            context,
            lumpVariables,
            projectRoot: dir,
            workspacePath: dir,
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

        return { agent, commandModules, loaded, calls };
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

    // agent-config: unskip in the impl stage.
    it.skip('creates the agent.prompt() session with createSession on the first prompt, then reuses it', async () => {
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

    it('refuses a session id that this run already gave to another command', async () => {
        const catalog = new Map<string, AgentCommandModule>([
            ['alpha', { command: fixtureCommand('alpha'), createSession: async () => 'alpha-session' }],
            ['beta', { command: fixtureCommand('beta'), createSession: async () => 'beta-session' }],
        ]);
        const { agent } = openAgent({ catalog, agent: { command: 'alpha' } });
        const session = await agent.session('alpha');

        const again = await agent.session('alpha', { sessionId: session.sessionId });
        expect(again.sessionId).toBe(session.sessionId);

        await expect(agent.session('beta', { sessionId: session.sessionId })).rejects.toThrow(
            'Session alpha-session belongs to command alpha, not beta.',
        );
    });

    it('passes an unknown session id through to the command', async () => {
        const alpha = fixtureCommand('alpha');
        let created = 0;
        const { agent } = openAgent({
            catalog: new Map([[
                'alpha',
                {
                    command: alpha,
                    createSession: async () => {
                        created += 1;
                        return 'created';
                    },
                },
            ]]),
            agent: { command: 'alpha' },
        });

        const session = await agent.session({ sessionId: 'from-earlier-run' });
        expect(session.sessionId).toBe('from-earlier-run');
        await session.prompt('resume');

        expect(created).toBe(0);
        expect(await readArgv()).toMatchObject([
            { command: 'alpha', prompt: 'resume', sessionId: 'from-earlier-run' },
        ]);
    });

    it('sends a later prompt to the same session when sessionId is reused', async () => {
        const alpha = fixtureCommand('alpha');
        const { agent, calls } = openAgent({
            catalog: new Map([['alpha', { command: alpha, createSession: async () => 'chat-1' }]]),
            agent: { command: 'alpha' },
        });

        const session = await agent.session('alpha');
        await session.prompt('first');
        const again = await agent.session({ sessionId: session.sessionId });
        await again.prompt('second');

        expect(again.sessionId).toBe('chat-1');
        expect(await readArgv()).toMatchObject([
            { command: 'alpha', prompt: 'first', sessionId: 'chat-1' },
            { command: 'alpha', prompt: 'second', sessionId: 'chat-1' },
        ]);
        expect(calls.map((call) => call.commandName)).toEqual(['alpha', 'alpha']);
    });

    it('gives every call a sessionId, from createSession, a UUID or the author', async () => {
        const catalog = new Map<string, AgentCommandModule>([
            ['alpha', { command: fixtureCommand('alpha'), createSession: async () => 'alpha-session' }],
            ['beta', { command: fixtureCommand('beta'), createSession: async () => 'beta-session' }],
        ]);
        const { agent, calls } = openAgent({ catalog, agent: { command: 'alpha' } });

        await agent.prompt('default');
        await (await agent.session('beta')).prompt('created');
        await (await agent.session(fixtureCommand('custom'))).prompt('uuid');
        await (await agent.session('beta', { sessionId: 'given' })).prompt('given');

        expect(calls.map((call) => call.sessionId)).toEqual([
            'alpha-session',
            'beta-session',
            expect.stringMatching(UUID),
            'given',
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
        // agent-config: unskip in the impl stage.
        it.skip('layers prompt options the lump\'s agent, then session, then call', async () => {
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

        // agent-config: unskip in the impl stage.
        it.skip('keeps agent.options.permissions when a call sets only outputDetail', async () => {
            const { agent } = openAgent({
                catalog: new Map([['alpha', { command: fixtureCommand('alpha') }]]),
                agent: { command: 'alpha', options: { permissions: { mode: 'plan' } } },
            });

            await agent.prompt('hi', { options: { outputDetail: 'loud' } });

            const [record] = await readArgv();
            expect(record?.options).toEqual({ permissions: { mode: 'plan' }, outputDetail: 'loud' });
        });

        // agent-config: unskip in the impl stage.
        it.skip('gives the lump\'s agent.model to createSession for agent.prompt() and agent.session()', async () => {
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

        // agent-config: unskip in the impl stage.
        it.skip('guard: the preset keys of lumpVariables reach no call setting and no createSession', async () => {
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
