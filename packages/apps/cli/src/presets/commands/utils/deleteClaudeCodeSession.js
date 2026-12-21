import { readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Deletes a Claude Code session: `<config dir>/projects/<any folder>/<id>.jsonl` and its sibling
 * `<id>/` folder, the config dir being `CLAUDE_CONFIG_DIR` or `~/.claude`. Nothing found is not an error.
 */
export async function deleteClaudeCodeSession(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.includes('/') || sessionId.includes('..')) return;
    const projectsDir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
    let folders;
    try {
        folders = await readdir(projectsDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const folder of folders) {
        if (!folder.isDirectory()) continue;
        await rm(join(projectsDir, folder.name, `${sessionId}.jsonl`), { force: true });
        await rm(join(projectsDir, folder.name, sessionId), { recursive: true, force: true });
    }
}
