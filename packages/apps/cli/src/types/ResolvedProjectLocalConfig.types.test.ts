/**
 * `ResolvedProjectLocalConfig` is a plain TypeScript type (so `@lumpcode/cli-types` typings carry no `zod`
 * import), and must stay equal to what the CLI schema parses. Backlog: cli-bundled-authoring-packages.
 */
import type * as z from 'zod';
import { describe, expectTypeOf, it } from 'vitest';

import type { resolvedProjectLocalConfigSchema } from '../utils/projectLocalConfigSchema';
import type { ResolvedProjectLocalConfig } from './ResolvedProjectLocalConfig';

describe.skip('ResolvedProjectLocalConfig', () => {
    it('equals z.infer of resolvedProjectLocalConfigSchema', () => {
        expectTypeOf<ResolvedProjectLocalConfig>().toEqualTypeOf<z.infer<typeof resolvedProjectLocalConfigSchema>>();
    });
});
