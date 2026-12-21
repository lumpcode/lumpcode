import { stat } from 'node:fs/promises';

import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';

/**
 * Antigravity (`agy`) documents no storage path, only its CLI: `agy conversations list --limit 0`
 * prints every saved conversation as a table whose first column is the full id, and
 * `agy conversations clean --yes <id>` deletes one. Both run in the session's workspace when it
 * exists, since agy scopes conversations to the folder it starts in.
 */
const OPTIONS = { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 };

async function isDirectory(path) {
    try {
        return typeof path === 'string' && path !== '' && (await stat(path)).isDirectory();
    } catch {
        return false;
    }
}

async function listed({ sessionId, options }) {
    let stdout;
    try {
        ({ stdout } = await execFileIgnoreStdin('agy', ['conversations', 'list', '--limit', '0'], options));
    } catch (error) {
        throw new Error(`agy conversations list failed: ${error?.stderr || error}`);
    }
    return stdout.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[0] === sessionId);
}

/** A removed workspace runs from the current folder, where a conversation of that workspace may not be listed. */
export async function antigravitySessionExists({ sessionId, workspacePath }) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    const options = (await isDirectory(workspacePath)) ? { ...OPTIONS, cwd: workspacePath } : OPTIONS;
    return listed({ sessionId, options });
}

/**
 * An id the list does not show is not passed to `clean`: it resolves when the workspace exists,
 * and throws when it is gone (the conversation may only be listed from that folder, so the data
 * may be left). `clean` skips a conversation open in another process, so a conversation still
 * listed afterwards throws too.
 */
export async function deleteAntigravitySession({ sessionId, workspacePath }) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const inWorkspace = await isDirectory(workspacePath);
    const options = inWorkspace ? { ...OPTIONS, cwd: workspacePath } : OPTIONS;
    if (!(await listed({ sessionId, options }))) {
        if (inWorkspace) return;
        throw new Error(`agy conversation ${sessionId} not listed outside its removed workspace ${workspacePath}`);
    }
    try {
        await execFileIgnoreStdin('agy', ['conversations', 'clean', '--yes', sessionId], options);
    } catch (error) {
        throw new Error(`agy conversations clean ${sessionId} failed: ${error?.stderr || error}`);
    }
    if (await listed({ sessionId, options })) {
        throw new Error(`agy conversation ${sessionId} still listed after clean (open in another process?)`);
    }
}
