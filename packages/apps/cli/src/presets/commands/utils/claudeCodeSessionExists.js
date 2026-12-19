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
 * True when Claude Code already holds this session: a later prompt must `--resume` it, since
 * `--session-id` only creates one and fails with "Session ID ... is already in use".
 * Claude Code keeps each session as `<config dir>/projects/<project folder>/<id>.jsonl`, the
 * config dir being `CLAUDE_CONFIG_DIR` or `~/.claude`. Every project folder is looked at, so the
 * check does not depend on how Claude Code names the folder after the working directory.
 */
export async function claudeCodeSessionExists(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    const projectsDir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
    let folders;
    try {
        folders = await readdir(projectsDir, { withFileTypes: true });
    } catch {
        return false;
    }
    for (const folder of folders) {
        if (folder.isDirectory() && (await exists(join(projectsDir, folder.name, `${sessionId}.jsonl`)))) return true;
    }
    return false;
}
