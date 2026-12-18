import { type Failure, success, type Success } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';

export async function resolveLumpDisabled(
    disabled: LumpJsConfig['disabled'] | undefined,
): Promise<Success<{ disabled: boolean }> | Failure<string>> {
    if (disabled === undefined || disabled === false) {
        return success({ disabled: false });
    }
    if (disabled === true) {
        return success({ disabled: true });
    }
    return success({ disabled: Boolean(await disabled()) });
}
