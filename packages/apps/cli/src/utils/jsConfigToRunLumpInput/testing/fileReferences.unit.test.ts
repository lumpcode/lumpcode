import { describe, it, expect } from 'vitest';

import {
    agentCommandOf,
    commandFnCallArgs,
    resolveWithFixtures,
} from './testHelpers';

describe('jsConfigToRunLumpInput command file references', () => {
    it('loads command modules from a lump-relative .js file path through the workflow agent', async () => {
        const result = await resolveWithFixtures({ command: './agents/file-agent.js' });
        if (!result.success) throw new Error(result.data);
        const commandFn = await agentCommandOf(result.data);
        expect(commandFn.commandName).toBe('./agents/file-agent.js');
        expect(await commandFn(commandFnCallArgs)).toEqual({
            executable: 'file-agent',
            args: ['--from-file'],
        });
    });

    it('fails the agent call when a command module file is missing', async () => {
        const result = await resolveWithFixtures({ command: './agents/missing.js' });
        if (!result.success) throw new Error(result.data);
        await expect(agentCommandOf(result.data)).rejects.toThrow(
            'Command module file not found: ./agents/missing.js',
        );
    });
});
