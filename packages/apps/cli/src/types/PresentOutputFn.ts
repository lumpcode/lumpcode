import type { JsonObject, LumpVariables } from '@lumpcode/core';

import type { OutputDetail } from './OutputDetail';

export type PresentOutputFn = (input: {
    stream: 'stdout' | 'stderr';
    chunk: string;
    outputDetail: OutputDetail;
}) => string | undefined;

export type PresentOutputFnFactoryInput<Options extends JsonObject = JsonObject> = {
    lumpVariables: LumpVariables;
    /** The prompt call's resolved options; `{}` when none is set. */
    options: Partial<Options>;
    contextName: string;
    executable: string;
    commandName?: string;
};

export type PresentOutputFnFactory<Options extends JsonObject = JsonObject> = (
    input: PresentOutputFnFactoryInput<Options>,
) => PresentOutputFn;
