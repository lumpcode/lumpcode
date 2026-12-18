import type { Logger } from '@lumpcode/core';

import type { OutputDetail } from '../../types/OutputDetail';

function isOutputDetail(value: unknown): value is OutputDetail {
    return value === 'loud' || value === 'quiet';
}

/** Reads `options.outputDetail`, already layered call → session → lump (`agent.options`) by resolveAgentCallSettings. */
export function resolveOutputDetail({
    options = {},
    logger,
}: {
    options?: Record<string, unknown>;
    logger?: Pick<Logger, 'warn'>;
} = {}): OutputDetail {
    const value = options.outputDetail;
    if (value === undefined) return 'loud';
    if (!isOutputDetail(value)) {
        logger?.warn(`Invalid outputDetail value: ${JSON.stringify(value)}; using 'loud'.`);
        return 'loud';
    }
    return value;
}
