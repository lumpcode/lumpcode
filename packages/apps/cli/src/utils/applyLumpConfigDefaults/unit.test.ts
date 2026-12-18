import { describe, expect, it } from 'vitest';

import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from './main';

/**
 * clean-local-project-json-config D* — skipped until applyLumpConfigDefaults lands.
 */
describe('applyLumpConfigDefaults (clean-local-project-json-config)', () => {
    const baseResolved: ResolvedProjectLocalConfig = {
        projectName: 'demo',
        mode: 'shared',
        primaryBranch: 'main',
        command: 'cursor',
        maximumNumberOfConcurrentBranches: 2,
        keepHistory: true,
        writeTranscripts: true,
        verbose: true,
    };

    /** The lump's agent field (agent-config) and the result read through it. */
    type AgentConfig = { command?: unknown; model?: string; extraArgs?: string[]; options?: Record<string, unknown> };
    type WithAgent = LumpJsConfig & { agent?: AgentConfig };

    function apply(jsConfig: LumpJsConfig | WithAgent, resolved: ResolvedProjectLocalConfig = baseResolved): WithAgent {
        return applyLumpConfigDefaults({ jsConfig: jsConfig as LumpJsConfig, resolved }) as WithAgent;
    }

    // agent-config: unskip in the impl stage.
    it.skip('D1: all undefined on lump filled from resolved, the command as agent.command', () => {
        const result = apply({});
        expect(result.agent).toEqual({ command: 'cursor' });
        expect('command' in result).toBe(false);
        expect(result.maximumNumberOfConcurrentBranches).toBe(2);
        expect(result.keepHistory).toBe(true);
        expect(result.writeTranscripts).toBe(true);
        expect(result.verbose).toBe(true);
    });

    it('D2: the lump\'s agent.command wins, a tag or a module', () => {
        expect(apply({ agent: { command: 'copilot' } }).agent).toEqual({ command: 'copilot' });
        const mod = { command: () => null };
        expect(apply({ agent: { command: mod, model: 'm' } }).agent).toEqual({ command: mod, model: 'm' });
    });

    // agent-config: unskip in the impl stage.
    it.skip('fills agent.command into a lump agent that leaves it out, keeping model, extraArgs and options', () => {
        const result = apply({
            agent: { model: 'm', extraArgs: ['--x'], options: { permissions: { mode: 'plan' } } },
        });
        expect(result.agent).toEqual({
            command: 'cursor',
            model: 'm',
            extraArgs: ['--x'],
            options: { permissions: { mode: 'plan' } },
        });
        expect('command' in result).toBe(false);
    });

    it('leaves agent out when neither the lump nor project / local sets a command', () => {
        const { command: _command, ...withoutCommand } = baseResolved;
        expect(apply({}, withoutCommand).agent).toBeUndefined();
        expect(apply({ agent: { model: 'm' } }, withoutCommand).agent).toEqual({ model: 'm' });
    });

    it('D3: lump keepHistory false not overridden', () => {
        const result = apply({ keepHistory: false });
        expect(result.keepHistory).toBe(false);
    });

    it('lump writeTranscripts false is kept', () => {
        const result = apply({ writeTranscripts: false });
        expect(result.writeTranscripts).toBe(false);
    });

    it('lump writeTranscripts true is kept when resolved is false', () => {
        const resolved: ResolvedProjectLocalConfig = {
            ...baseResolved,
            writeTranscripts: false,
        };
        const result = apply({ writeTranscripts: true }, resolved);
        expect(result.writeTranscripts).toBe(true);
    });

    it('D4: lump cap 0 not overridden', () => {
        const result = apply({ maximumNumberOfConcurrentBranches: 0 });
        expect(result.maximumNumberOfConcurrentBranches).toBe(0);
    });

    it('D5: lump verbose false not overridden', () => {
        const result = apply({ verbose: false });
        expect(result.verbose).toBe(false);
    });

    // agent-config: unskip in the impl stage.
    it.skip('D6: explicit undefined agent.command inherits', () => {
        const result = apply({ agent: { command: undefined, model: 'm' } });
        expect(result.agent).toEqual({ command: 'cursor', model: 'm' });
    });

    // agent-config: unskip in the impl stage.
    it.skip('D7: uses resolved value (local already won over project); no re-read', () => {
        const resolved: ResolvedProjectLocalConfig = {
            ...baseResolved,
            command: 'copilot',
        };
        const result = apply({ agent: { model: 'm' } }, resolved);
        expect(result.agent).toEqual({ command: 'copilot', model: 'm' });
    });

    // agent-config: unskip in the impl stage.
    it.skip('D8: does not touch other lump keys', () => {
        const result = apply({
            baseBranch: 'feature/x',
            numberOfContextsPerBranch: 3,
        } as LumpJsConfig);
        expect(result.baseBranch).toBe('feature/x');
        expect(result.numberOfContextsPerBranch).toBe(3);
        expect(result.agent?.command).toBe('cursor');
    });

    it('D9: no project verbose backdoor when resolved omits verbose', () => {
        const resolved: ResolvedProjectLocalConfig = {
            projectName: 'demo',
            mode: 'shared',
            primaryBranch: 'main',
            command: 'cursor',
        };
        const result = apply({}, resolved);
        expect(result.verbose).toBeUndefined();
    });

    it('D10: pure — same inputs twice; does not mutate input jsConfig', () => {
        const jsConfig: WithAgent = { baseBranch: 'main', agent: { model: 'm' } };
        const first = apply(jsConfig);
        const second = apply(jsConfig);
        expect(first).toEqual(second);
        expect(jsConfig.agent).toEqual({ model: 'm' });
        expect(jsConfig.keepHistory).toBeUndefined();
        expect(jsConfig.verbose).toBeUndefined();
        expect(jsConfig.maximumNumberOfConcurrentBranches).toBeUndefined();
        expect(jsConfig.baseBranch).toBe('main');
    });
});
