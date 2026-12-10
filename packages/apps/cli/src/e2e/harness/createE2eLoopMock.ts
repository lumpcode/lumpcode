/** Lump `config.js` with a workflow: write wrong content, validate per attempt until mocked success, write the attempts marker. */
export function createE2eLoopLumpConfigJs(input: {
    lumpName: string;
    contextName: string;
    /** Validation failures before mocked success (default 3). */
    failuresBeforeSuccess?: number;
}): string {
    const { lumpName, contextName, failuresBeforeSuccess = 3 } = input;
    const successAttempt = failuresBeforeSuccess + 1;

    return `import fs from 'node:fs';
import path from 'node:path';

const LOOP_CONTEXT = '${contextName}';
const LOOP_LUMP = '${lumpName}';
const SUCCESS_ATTEMPT = ${successAttempt};

function loopTargetPath(workspacePath, context) {
    return path.join(workspacePath, \`loop-\${context.variables.NAME}.txt\`);
}

function writeLoopMarker(workspacePath, attempts) {
    const markerDir = path.join(workspacePath, '.lumpcode', 'e2e-markers', LOOP_LUMP);
    fs.mkdirSync(markerDir, { recursive: true });
    fs.writeFileSync(path.join(markerDir, \`\${LOOP_CONTEXT}.done\`), \`attempts:\${attempts}\`);
}

export default {
    baseBranch: 'main',
    getContextListFn: async () => [{ name: LOOP_CONTEXT, variables: { NAME: LOOP_CONTEXT } }],
    numberOfContextsPerBranch: 1,
    async workflow({ context, shell, workspacePath }) {
        fs.writeFileSync(loopTargetPath(workspacePath, context), 'wrong content');
        let attempts = 0;
        let isValid = false;
        while (!isValid) {
            attempts += 1;
            const validated = await shell('echo ok');
            if (!validated.succeeded) return { succeeded: false, push: false, message: validated.output };
            isValid = attempts >= SUCCESS_ATTEMPT;
        }
        writeLoopMarker(workspacePath, attempts);
    },
};
`;
}
