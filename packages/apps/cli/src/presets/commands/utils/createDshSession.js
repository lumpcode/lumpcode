import { BOOTSTRAP_PROMPT } from './bootstrapPrompt.js';
import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';
import { parseDshSessionId } from './parseDshSessionId.js';

const FAILURE = 'Failed to create DSH session:';

/**
 * dsh has no command that only creates a session, so one headless prompt runs in `workspacePath`
 * (dsh keys its storage by that folder) and its opening `session` event gives the id.
 */
export async function createDshSession({ workspacePath } = {}) {
    const args = ['headless', '--json', '--', BOOTSTRAP_PROMPT];
    try {
        const { stdout, stderr } = await execFileIgnoreStdin('dsh', args, {
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024,
            ...(typeof workspacePath === 'string' && workspacePath.length > 0 ? { cwd: workspacePath } : {}),
        });
        const sessionId = parseDshSessionId(stdout) ?? parseDshSessionId(stderr);
        if (!sessionId) throw new Error(`${FAILURE} no session id returned`);
        return sessionId;
    } catch (error) {
        if (error?.message?.startsWith(FAILURE)) throw error;
        const sessionId = parseDshSessionId(error?.stdout) ?? parseDshSessionId(error?.stderr);
        if (sessionId) return sessionId;
        throw new Error(`${FAILURE} ${error}`);
    }
}
