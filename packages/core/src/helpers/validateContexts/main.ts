import type { Context, Failure, Success } from '../../types';

/**
 * Validates what `contexts` returned: a list of named contexts whose variables are a JSON
 * object. Replaces `validateContextListNames`.
 * Stub from the contexts testImpl stage: the impl stage writes it.
 */
export function validateContexts(_contexts: unknown): Success<Context[]> | Failure<string> {
    throw new Error('validateContexts: not implemented');
}
