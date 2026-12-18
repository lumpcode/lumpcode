import type { JsonObject } from '@lumpcode/core';

/** One layer of agent call settings: the lump's, a session's or a single call's. */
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

/**
 * Layers call → session → lump (the lump's `agent` minus `command`). `options` layers per
 * top-level key. Throws when the chosen extraArgs is not a string array.
 */
export function resolveAgentCallSettings(input: {
    lump?: AgentCallSettingsLayer;
    session?: AgentCallSettingsLayer;
    call?: AgentCallSettingsLayer;
}): AgentCallSettings {
    const layers = [input.lump ?? {}, input.session ?? {}, input.call ?? {}];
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
