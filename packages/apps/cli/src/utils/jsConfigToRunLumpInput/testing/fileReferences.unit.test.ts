import * as path from 'node:path';
import { describe, it, expect } from 'vitest';

import type { LumpJsConfig } from '../../../types';
import * as validateModule from '../../validateLumpJsConfigFields';
import { validateLumpJsConfigFields } from '../../validateLumpJsConfigFields';
import {
    agentCommandOf,
    commandFnCallArgs,
    LOCAL_CONFIG_PATH,
    makeConfig,
    resolveWithFixtures,
} from './testHelpers';

const FILE_AGENT_PATH = path.join(LOCAL_CONFIG_PATH, 'lumps', 'my-lump', 'agents', 'file-agent.js');

// agent-config: unskip in the impl stage.
describe.skip('jsConfigToRunLumpInput command file references (agent-config)', () => {
    const { AGENT_COMMAND_FILE_PATH } = validateModule as unknown as { AGENT_COMMAND_FILE_PATH: string };

    it('fails the load of a lump-relative file path agent.command with AGENT_COMMAND_FILE_PATH', () => {
        for (const command of ['./agents/file-agent.js', './agents/missing.js']) {
            expect(validateLumpJsConfigFields({
                config: makeConfig({ agent: { command } } as Partial<LumpJsConfig>),
                lumpName: 'my-lump',
                localConfigFolderPath: LOCAL_CONFIG_PATH,
            })).toEqual({ success: false, data: AGENT_COMMAND_FILE_PATH });
        }
    });

    it('runs the same module imported and passed as agent.command', async () => {
        const fileAgent = await import(FILE_AGENT_PATH) as Record<string, unknown>;
        const config = { agent: { command: fileAgent } } as Partial<LumpJsConfig>;
        expect(validateLumpJsConfigFields({
            config: makeConfig(config),
            lumpName: 'my-lump',
            localConfigFolderPath: LOCAL_CONFIG_PATH,
        }).success).toBe(true);

        const result = await resolveWithFixtures(config);
        if (!result.success) throw new Error(result.data);
        const commandFn = await agentCommandOf(result.data);
        expect(await commandFn(commandFnCallArgs)).toEqual({
            executable: 'file-agent',
            args: ['--from-file'],
        });
    });
});
