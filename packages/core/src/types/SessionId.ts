import type { Tagged } from './Tagged';

/**
 * An agent's real session id (Claude Code / Copilot UUID, Codex thread id, OpenCode session id).
 */
export type SessionId = Tagged<string, 'SessionId'>;
