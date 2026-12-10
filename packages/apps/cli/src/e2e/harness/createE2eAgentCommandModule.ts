import { DEFAULT_RUNNABLE_WORKFLOW_SOURCE, runnableLumpConfigTsSource } from '../../testing/runnableLumpConfigTs';

export const E2E_MOCK_AGENT_SCRIPT_BASENAME = 'e2e-mock-agent.cjs';

/** CJS script invoked as `node e2e-mock-agent.cjs <contextName>` (avoids fragile `node -e` on Windows). */
export function createE2eMockAgentScript(input: {
    lumpName: string;
    writeWorkspaceCwd?: boolean;
}): string {
    const markerDir = `.lumpcode/e2e-markers/${input.lumpName}`;
    const writeCwd = input.writeWorkspaceCwd
        ? `fs.writeFileSync('${markerDir}/workspace-cwd.txt', process.cwd());\n`
        : '';
    return `'use strict';
const fs = require('node:fs');
const contextName = process.argv[2];
const markerDir = '${markerDir}';
fs.mkdirSync(markerDir, { recursive: true });
${writeCwd}fs.writeFileSync(\`\${markerDir}/\${contextName}.done\`, '');
`;
}

function e2eMockAgentScriptPathExpr(input: { lumpName: string }): string {
    return `fileURLToPath(new URL('../lumps/${input.lumpName}/${E2E_MOCK_AGENT_SCRIPT_BASENAME}', import.meta.url))`;
}

function e2eMockAgentCommandFnBody(input: { scriptPathExpr: string }): string {
    return `({ context }) => ({
  executable: process.env.LUMPCODE_E2E_NODE || 'node',
  args: [${input.scriptPathExpr}, context.name],
})`;
}

/** Source of a command module that writes an e2e completion marker instead of calling a real agent. */
export function createE2eAgentCommandModule(input: { lumpName: string }): string {
    return `import { fileURLToPath } from 'node:url';

export const command = ${e2eMockAgentCommandFnBody({
        scriptPathExpr: e2eMockAgentScriptPathExpr({ lumpName: input.lumpName }),
    })};

export const setup = () => ({ contextRunState: { e2eRan: true } });

export const teardown = () => {};
`;
}

/** Default inline `config.ts` body for E2E lumps using the preset e2e agent command. */
export function defaultE2eTsLumpConfig(input: {
    command?: string;
    extraFields?: string;
} = {}): string {
    const command = input.command ?? 'e2e-agent';
    const extra = input.extraFields ? `\n  ${input.extraFields}` : '';
    return `export default {
  contextListJson: { NAME: '{NAME}.md' },
  command: '${command}',
  numberOfContextsPerBranch: 1,${extra}
  workflow: ${DEFAULT_RUNNABLE_WORKFLOW_SOURCE},
};`;
}

/**
 * Default lump `config.ts` source: README contexts, one per branch, a workflow calling
 * `agent.prompt` with `E2E <NAME>`, wired to the e2e agent command when `command` is set.
 * `fields` are merged over the defaults (undefined fields are omitted); `workflowSource` replaces the workflow.
 */
export function defaultE2eLumpConfigTs(input: {
    command?: string;
    fields?: Record<string, unknown>;
    workflowSource?: string;
} = {}): string {
    return runnableLumpConfigTsSource({
        fields: {
            baseBranch: 'main',
            contextListJson: { NAME: '{NAME}.md' },
            command: input.command,
            numberOfContextsPerBranch: 1,
            ...input.fields,
        },
        ...(input.workflowSource !== undefined ? { workflowSource: input.workflowSource } : {}),
    });
}
