import type { ContextResult } from './ContextResult';
import type { RunLumpFailureReason } from './RunLumpFailureReason';

export type RunLumpFailureData = {
    message: string;
    reason?: RunLumpFailureReason;
    /** Contexts that produced a result before the run failed. */
    contextResults?: ContextResult[];
};
