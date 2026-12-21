import { createRequire } from 'node:module';

import type * as esbuildModule from 'esbuild';

const requireEsbuild = createRequire(import.meta.url);
const actualEsbuild = requireEsbuild('esbuild') as typeof esbuildModule;

export const build: typeof actualEsbuild.build = (...args) => actualEsbuild.build(...args);

export default actualEsbuild;
