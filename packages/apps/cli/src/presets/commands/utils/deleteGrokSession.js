import { readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Deletes a Grok Build session where `grokSessionExists` finds it: `<home>/agent-host/sessions/<id>`
 * and `<home>/sessions/<any folder>/<id>`, the home being `GROK_HOME` or `~/.grok`.
 * Nothing found is not an error.
 */
export async function deleteGrokSession(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) return;
    const home = env.GROK_HOME || join(homedir(), '.grok');
    await rm(join(home, 'agent-host', 'sessions', sessionId), { recursive: true, force: true });
    const sessionsDir = join(home, 'sessions');
    let folders;
    try {
        folders = await readdir(sessionsDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const folder of folders) {
        if (folder.isDirectory()) await rm(join(sessionsDir, folder.name, sessionId), { recursive: true, force: true });
    }
}
