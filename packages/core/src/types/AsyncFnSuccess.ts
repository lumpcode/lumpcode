import type { ExtractSuccess } from './ExtractSuccess';

export type AsyncFnSuccess<T extends (...args: never[]) => Promise<unknown>> = ExtractSuccess<Awaited<ReturnType<T>>>;
