import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';

/**
 * OpenCode keeps sessions in a SQLite database (`~/.local/share/opencode/opencode.db`), so both go
 * through its CLI. `opencode export <id>` and `opencode session delete <id>` find a session from any
 * directory and fail with "Session not found: <id>" for an unknown one.
 */
const NOT_FOUND = /Session not found/i;
const OPTIONS = { encoding: 'utf8', timeout: 30_000, maxBuffer: 512 * 1024 * 1024 };

function isNotFound(error) {
    return NOT_FOUND.test(`${error?.stderr ?? ''}${error?.stdout ?? ''}`);
}

export async function openCodeSessionExists(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    try {
        await execFileIgnoreStdin('opencode', ['export', sessionId], OPTIONS);
        return true;
    } catch (error) {
        if (isNotFound(error)) return false;
        throw new Error(`opencode export ${sessionId} failed: ${error?.stderr || error}`);
    }
}

/** Nothing found is not an error. */
export async function deleteOpenCodeSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    try {
        await execFileIgnoreStdin('opencode', ['session', 'delete', sessionId], OPTIONS);
    } catch (error) {
        if (isNotFound(error)) return;
        throw new Error(`opencode session delete ${sessionId} failed: ${error?.stderr || error}`);
    }
}
