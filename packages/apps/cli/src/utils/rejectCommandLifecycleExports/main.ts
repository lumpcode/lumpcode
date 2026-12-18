import type { Failure, Success } from '@lumpcode/core';

/**
 * Fails when a command module still exports `setup` or `teardown` (removed in 0.12.0).
 * Stub from the remove-lifecycle-hooks testImpl stage: the impl stage writes it.
 */
export function rejectCommandLifecycleExports(_input: {
    module: object;
    name: string;
}): Success<void> | Failure<string> {
    throw new Error('rejectCommandLifecycleExports: not implemented');
}
