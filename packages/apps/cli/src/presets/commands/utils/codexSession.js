import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';

const NOT_FOUND = /No active or archived session found/i;

/** Codex writes each session as `<CODEX_HOME>/<folder>/YYYY/MM/DD/rollout-<time>-<id>.jsonl[.zst]` (CODEX_HOME: `~/.codex`). */
async function hasRollout(folder, sessionId) {
    let entries;
    try {
        entries = await readdir(folder, { recursive: true, withFileTypes: true });
    } catch {
        return false;
    }
    return entries.some((entry) => entry.isFile() && entry.name.startsWith('rollout-') && /\.jsonl(\.zst)?$/.test(entry.name) && entry.name.replace(/\.jsonl(\.zst)?$/, '').endsWith(`-${sessionId}`));
}

function codexHome(env) {
    return env.CODEX_HOME || join(homedir(), '.codex');
}

/** True when a rollout file of the session is under `sessions/` (archived ones are not resumed). */
export async function codexSessionExists(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    return hasRollout(join(codexHome(env), 'sessions'), sessionId);
}

/** `codex delete --force <id>` (without `--force` it asks for a terminal confirmation). Nothing found is not an error. */
export async function deleteCodexSession(sessionId, env = process.env) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const home = codexHome(env);
    if (!(await hasRollout(join(home, 'sessions'), sessionId)) && !(await hasRollout(join(home, 'archived_sessions'), sessionId))) return;
    try {
        await execFileIgnoreStdin('codex', ['delete', '--force', sessionId], { encoding: 'utf8', timeout: 30_000 });
    } catch (error) {
        if (NOT_FOUND.test(`${error?.stderr ?? ''}${error?.stdout ?? ''}`)) return;
        throw new Error(`codex delete ${sessionId} failed: ${error?.stderr || error}`);
    }
}
