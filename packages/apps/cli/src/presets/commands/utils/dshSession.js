import { readdir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * dsh has no session-delete command, so the preset reads and removes its files. The layout ports
 * `@deepseek-ai/dsh-session-persistence-jsonl` (`format.ts`, 0.2.2-rc.5):
 * `<dshHome>/sessions/<projectKey(realpath(workspacePath))>/<encodeSegment(sessionId)>/`,
 * the home being `DSH_HOME` when non-blank, else `~/.dsh`.
 */

const SAFE_UNIT = /^[A-Za-z0-9._-]$/;
/** `session.jsonl`, `session.v<N>.jsonl` (no leading zero), each optionally `.zstd`. */
const CANONICAL_LOG = /^session(?:\.v[1-9][0-9]*)?\.jsonl(?:\.zstd)?$/;

function escapeUnit(code) {
    return `~${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** dsh's injective path-segment escape for a session id. */
export function encodeSegment(raw) {
    if (raw.length === 0) throw new Error('cannot encode an empty path segment');
    if (raw === '.') return '~002E';
    if (raw === '..') return '~002E~002E';
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        const ch = String.fromCharCode(code);
        out += ch !== '~' && SAFE_UNIT.test(ch) ? ch : escapeUnit(code);
    }
    return out;
}

/** dsh's readable project directory name for a working directory. */
export function projectKey(cwd) {
    if (cwd.length === 0) throw new Error('cannot encode an empty project path');
    let readable = '';
    let separatorRun = false;
    for (let i = 0; i < cwd.length; i++) {
        const code = cwd.charCodeAt(i);
        const ch = String.fromCharCode(code);
        if (ch === '/' || ch === '\\' || ch === ':') {
            if (!separatorRun) readable += '-';
            separatorRun = true;
        } else {
            readable += ch !== '~' && SAFE_UNIT.test(ch) ? ch : escapeUnit(code);
            separatorRun = false;
        }
    }
    return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

export function resolveDshHome(env = process.env) {
    const configured = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
    if (!configured) return join(homedir(), '.dsh');
    const raw = env.DSH_HOME;
    if (raw === '~') return homedir();
    if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2));
    return resolve(raw);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.length > 0;
}

function isMissing(error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
}

/**
 * The realpath dsh saw as its cwd. A removed workspace (the sweep or `session-delete` after
 * teardown) resolves through its closest existing parent, so its session can still be deleted.
 */
async function resolveRemovedWorkspaceRealpath(workspacePath) {
    let missing = [];
    let current = resolve(workspacePath);
    for (;;) {
        try {
            return join(await realpath(current), ...missing);
        } catch (error) {
            const parent = dirname(current);
            if (!isMissing(error) || parent === current) throw error;
            missing = [basename(current), ...missing];
            current = parent;
        }
    }
}

/**
 * The session directory, or `null` when the input is invalid, or when the workspace is gone and
 * `removedWorkspace` is false (a session is only resumed in its existing workspace).
 */
async function resolveSessionDir({ sessionId, workspacePath }, env, { removedWorkspace }) {
    if (!isNonEmptyString(sessionId) || !isNonEmptyString(workspacePath)) return null;
    let cwd;
    try {
        cwd = await realpath(workspacePath);
    } catch (error) {
        if (!isMissing(error)) throw error;
        if (!removedWorkspace) return null;
        cwd = await resolveRemovedWorkspaceRealpath(workspacePath);
    }
    return join(resolveDshHome(env), 'sessions', projectKey(cwd), encodeSegment(sessionId));
}

/** True when the session directory holds a canonical dsh log; a lone `session.lock` is not a session. */
export async function dshSessionExists({ sessionId, workspacePath } = {}, env = process.env) {
    const dir = await resolveSessionDir({ sessionId, workspacePath }, env, { removedWorkspace: false });
    if (!dir) return false;
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
        if (isMissing(error)) return false;
        throw error;
    }
    return entries.some((entry) => entry.isFile() && CANONICAL_LOG.test(entry.name));
}

/** Removes only that session directory, also once its workspace is removed; nothing found is not an error. */
export async function deleteDshSession({ sessionId, workspacePath } = {}, env = process.env) {
    const dir = await resolveSessionDir({ sessionId, workspacePath }, env, { removedWorkspace: true });
    if (!dir) return;
    await rm(dir, { recursive: true, force: true });
}
