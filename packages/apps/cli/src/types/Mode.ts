/**
 * Describes how Lumpcode runs lumps against the user's git working copy.
 *
 * - `shared`: the current checkout is the user's day-to-day workspace.
 *   `run` rehearses in place on the current named branch (no git worktree,
 *   no `lump/…` branch, no auto commit or push).
 * - `dedicated`: the current checkout is dedicated to Lumpcode (typically a
 *   worker clone you do not edit). Lumpcode manages git worktrees for branch
 *   discovery and execution, pushes `lump/…` branches, and supports the background worker.
 */
export type Mode = 'shared' | 'dedicated';
