import { access, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

async function exists(path) {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

/**
 * True when Grok Build already holds this session: a later prompt must `--resume` it, since
 * `--session-id` only creates one and fails with "Session ID ... is already in use".
 * Grok keeps a session under `<home>/agent-host/sessions/<id>` or
 * `<home>/sessions/<encoded cwd>/<id>`, the home being `GROK_HOME` or `~/.grok`. Every cwd
 * folder is looked at, so the check does not depend on how Grok encodes the working directory.
 */
export async function grokSessionExists(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    const home = env.GROK_HOME || join(homedir(), '.grok');
    if (await exists(join(home, 'agent-host', 'sessions', sessionId))) return true;
    const sessionsDir = join(home, 'sessions');
    let folders;
    try {
        folders = await readdir(sessionsDir, { withFileTypes: true });
    } catch {
        return false;
    }
    for (const folder of folders) {
        if (folder.isDirectory() && (await exists(join(sessionsDir, folder.name, sessionId)))) return true;
    }
    return false;
}
