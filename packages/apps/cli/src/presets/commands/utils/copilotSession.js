import { rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Copilot keeps one folder per local session: `<COPILOT_HOME>/session-state/<id>/` (COPILOT_HOME:
 * `~/.copilot`, `copilot help config`). Its `session-store.db` is only a search index.
 */
function sessionFolder(sessionId, env) {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) return undefined;
    return join(env.COPILOT_HOME || join(homedir(), '.copilot'), 'session-state', sessionId);
}

export async function copilotSessionExists(sessionId, env = process.env) {
    const folder = sessionFolder(sessionId, env);
    if (!folder) return false;
    try {
        return (await stat(folder)).isDirectory();
    } catch {
        return false;
    }
}

/** Removes the session folder. Nothing found is not an error. */
export async function deleteCopilotSession(sessionId, env = process.env) {
    const folder = sessionFolder(sessionId, env);
    if (folder) await rm(folder, { recursive: true, force: true });
}
