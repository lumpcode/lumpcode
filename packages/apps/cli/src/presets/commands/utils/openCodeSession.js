import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';

/**
 * OpenCode keeps sessions in a SQLite database (`~/.local/share/opencode/opencode.db`), so both go
 * through its CLI. `opencode export <id>` (1.x; `opencode session export <id>` in 2.x) and
 * `opencode session delete <id>` find a session from any directory and fail with
 * "Session not found: <id>" for an unknown one.
 */
const NOT_FOUND = /Session not found/i;
/** How OpenCode 2.x refuses the 1.x `export <id>`. */
const NO_EXPORT_COMMAND = /Unexpected positional argument/i;
const OPTIONS = { encoding: 'utf8', timeout: 30_000, maxBuffer: 512 * 1024 * 1024 };

function outputOf(error) {
    return `${error?.stderr ?? ''}${error?.stdout ?? ''}`;
}

function isNotFound(error) {
    return NOT_FOUND.test(outputOf(error));
}

async function exportSession(sessionId) {
    try {
        await execFileIgnoreStdin('opencode', ['export', sessionId], OPTIONS);
    } catch (error) {
        if (!NO_EXPORT_COMMAND.test(outputOf(error))) throw error;
        await execFileIgnoreStdin('opencode', ['session', 'export', sessionId], OPTIONS);
    }
}

export async function openCodeSessionExists(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    try {
        await exportSession(sessionId);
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
