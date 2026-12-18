import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';

const LUMP_DEFAULT_KEYS = [
    'maximumNumberOfConcurrentBranches',
    'keepHistory',
    'writeTranscripts',
    'verbose',
] as const satisfies ReadonlyArray<keyof LumpJsConfig & keyof ResolvedProjectLocalConfig>;

/**
 * Overlay lump-default keys from resolved project+local onto a loaded lump config
 * (lump > local > project; inherit only when lump value is `undefined`). The resolved `command`
 * fills in `agent.command`, keeping the lump's `model`, `extraArgs` and `options`.
 * Does not mutate the input `jsConfig`.
 */
export function applyLumpConfigDefaults(input: {
    jsConfig: LumpJsConfig;
    resolved: ResolvedProjectLocalConfig;
}): LumpJsConfig {
    const { jsConfig, resolved } = input;
    const result: LumpJsConfig = { ...jsConfig };

    for (const key of LUMP_DEFAULT_KEYS) {
        if (result[key] !== undefined) {
            continue;
        }
        const fromResolved = resolved[key];
        if (fromResolved !== undefined) {
            (result as Record<string, unknown>)[key] = fromResolved;
        }
    }

    if (result.agent?.command === undefined && resolved.command !== undefined) {
        result.agent = { ...result.agent, command: resolved.command };
    }

    return result;
}
