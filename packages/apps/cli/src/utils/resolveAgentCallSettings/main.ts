import type { LumpVariables } from '@lumpcode/core';

/** One layer of agent call settings: a session's or a single call's. */
export type AgentCallSettingsLayer = {
    model?: string;
    extraArgs?: string[];
    options?: Record<string, unknown>;
};

export type AgentCallSettings = {
    model?: string;
    extraArgs?: string[];
    options: Record<string, unknown>;
};

/**
 * Layers call → session → lump level (`lumpVariables.model`, `extraArgs`,
 * `agentPermissions` → `options.permissions`, `outputDetail` → `options.outputDetail`).
 * `options` layers per top-level key. Throws when the chosen extraArgs is not a string array.
 */
export function resolveAgentCallSettings(_input: {
    lumpVariables: LumpVariables;
    session?: AgentCallSettingsLayer;
    call?: AgentCallSettingsLayer;
}): AgentCallSettings {
    throw new Error('resolveAgentCallSettings: not implemented (agent-command-module / module-type)');
}
