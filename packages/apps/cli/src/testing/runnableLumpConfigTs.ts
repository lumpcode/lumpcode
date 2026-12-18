import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { lumpDirPath } from '../utils/lumpDirPath';

/** Default runnable lump fields used across CLI tests and fixtures (the workflow is added at write time). */
export const MINIMAL_RUNNABLE_LUMP_CONFIG = {
    contexts: [],
    agent: { command: 'copilot' },
} as const;

/**
 * Default workflow: one `agent.prompt` call; a failed call fails the context without a push.
 * Only emitted into `config.ts`, so the parameter carries a type for strict editor checks.
 */
export const DEFAULT_RUNNABLE_WORKFLOW_SOURCE = `async ({ context, agent }: any) => {
    const result = await agent.prompt('E2E ' + (context.variables.NAME ?? context.name));
    if (!result.succeeded) return { succeeded: false, push: false, message: result.output };
  }`;

/**
 * `config.ts` source: `export default { ...fields, workflow }`. Fields go through JSON.stringify
 * (undefined fields are omitted); `workflowSource` (a function expression) replaces the default workflow.
 */
export function runnableLumpConfigTsSource(input: {
    fields?: Record<string, unknown>;
    workflowSource?: string;
} = {}): string {
    const fields = JSON.stringify(input.fields ?? {}, null, 2);
    const workflowSource = input.workflowSource ?? DEFAULT_RUNNABLE_WORKFLOW_SOURCE;
    return `export default {\n  ...${fields},\n  workflow: ${workflowSource},\n};\n`;
}

export async function writeRunnableLumpConfigTs(input: {
    /** Folder holding `lumps/` (the project's `.lumpcode/`). */
    localConfigFolderPath: string;
    lumpName: string;
    /** Shallow-merged over `MINIMAL_RUNNABLE_LUMP_CONFIG` before write. */
    configOverrides?: Record<string, unknown>;
    workflowSource?: string;
}): Promise<string> {
    const { localConfigFolderPath, lumpName, configOverrides, workflowSource } = input;
    const lumpDir = lumpDirPath({ localConfigFolderPath, lumpName });
    await fs.mkdir(lumpDir, { recursive: true });
    await fs.writeFile(
        path.join(lumpDir, 'config.ts'),
        runnableLumpConfigTsSource({
            fields: { ...MINIMAL_RUNNABLE_LUMP_CONFIG, ...configOverrides },
            ...(workflowSource !== undefined ? { workflowSource } : {}),
        }),
        'utf-8',
    );
    return lumpDir;
}
