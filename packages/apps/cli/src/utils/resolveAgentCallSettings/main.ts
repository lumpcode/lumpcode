import type { JsonObject, JsonValue, LumpVariables } from '@lumpcode/core';

/** One layer of agent call settings: a session's or a single call's. */
export type AgentCallSettingsLayer = {
    model?: string;
    extraArgs?: string[];
    options?: Partial<JsonObject>;
};

export type AgentCallSettings = {
    model?: string;
    extraArgs?: string[];
    options: JsonObject;
};

/** The lump level until agent-config: the preset keys of lumpVariables. */
function lumpLevel(lumpVariables: LumpVariables): AgentCallSettingsLayer {
    const options: JsonObject = {};
    if (lumpVariables.agentPermissions !== undefined) options.permissions = lumpVariables.agentPermissions as JsonValue;
    if (lumpVariables.outputDetail !== undefined) options.outputDetail = lumpVariables.outputDetail as JsonValue;
    return {
        ...(typeof lumpVariables.model === 'string' ? { model: lumpVariables.model } : {}),
        ...(lumpVariables.extraArgs !== undefined ? { extraArgs: lumpVariables.extraArgs as string[] } : {}),
        options,
    };
}

/**
 * Layers call → session → lump level (`lumpVariables.model`, `extraArgs`,
 * `agentPermissions` → `options.permissions`, `outputDetail` → `options.outputDetail`).
 * `options` layers per top-level key. Throws when the chosen extraArgs is not a string array.
 */
export function resolveAgentCallSettings(input: {
    lumpVariables: LumpVariables;
    session?: AgentCallSettingsLayer;
    call?: AgentCallSettingsLayer;
}): AgentCallSettings {
    const layers = [lumpLevel(input.lumpVariables), input.session ?? {}, input.call ?? {}];
    let model: string | undefined;
    let extraArgs: unknown;
    const options: JsonObject = {};
    for (const layer of layers) {
        if (layer.model !== undefined) model = layer.model;
        if (layer.extraArgs !== undefined) extraArgs = layer.extraArgs;
        for (const [key, value] of Object.entries(layer.options ?? {})) {
            if (value !== undefined) options[key] = value;
        }
    }
    if (extraArgs !== undefined
        && (!Array.isArray(extraArgs) || !extraArgs.every((entry) => typeof entry === 'string'))) {
        throw new Error('extraArgs must be an array of strings');
    }
    return {
        ...(model !== undefined ? { model } : {}),
        ...(extraArgs !== undefined ? { extraArgs: extraArgs as string[] } : {}),
        options,
    };
}
