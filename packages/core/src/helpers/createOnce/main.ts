import type { Logger, MaybePromise } from '../../types';

/**
 * The batch's once store: `once(fn, key = 'default')` runs `fn` on the first call with a key.
 * Stub from the workflow-once testImpl stage: the impl stage writes it and moves the
 * signature to the `Once` type in `types/Workflow.ts`.
 */
export function createOnce(_input: { logger?: Logger } = {}): <T>(fn: () => MaybePromise<T>, key?: string) => Promise<T> {
    throw new Error('createOnce: not implemented');
}
