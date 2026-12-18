import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { MIGRATE_0_12_DOCS_URL } from '../validateLumpJsConfigFields';

const LIFECYCLE_EXPORTS = ['setup', 'teardown'] as const;

/**
 * Fails when a command module still exports `setup` or `teardown` (removed in 0.12.0),
 * whatever the value. The only place this check lives.
 */
export function rejectCommandLifecycleExports(input: {
    module: object;
    name: string;
}): Success<void> | Failure<string> {
    const { module, name } = input;
    const exports = module as Record<string, unknown>;
    const found = LIFECYCLE_EXPORTS.filter((key) => exports[key] !== undefined);
    if (found.length === 0) return success(undefined);
    return failure(
        `Command module '${name}' exports ${found.join(' and ')}, removed in 0.12.0: `
        + `createSession alone creates sessions. Delete them. See ${MIGRATE_0_12_DOCS_URL}`,
    );
}
