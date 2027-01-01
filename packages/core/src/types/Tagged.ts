/**
 * Nominal tag attached to a primitive type at compile time (zero runtime cost).
 *
 * Uses a phantom string property rather than `unique symbol` so two copies of
 * `@lumpcode/core` declarations (for example a global `lumpcode` install and a
 * project dependency) agree that `Tagged<string, 'SessionId'>` is the same type.
 */
export type Tagged<Base, Tag extends string> = Base & { readonly __lumpcodeTag: Tag };

/** Absolute path to the main git worktree / project root. */
export type ProjectRoot = Tagged<string, 'ProjectRoot'>;

/** Path to the workspace directory where agent and shell commands execute. */
export type WorkspacePath = Tagged<string, 'WorkspacePath'>;

/** Git branch name (without `refs/heads/`). */
export type BranchName = Tagged<string, 'BranchName'>;

/** Validated context identifier unique within a lump (`[A-Za-z0-9_-]+`). */
export type ContextName = Tagged<string, 'ContextName'>;

/** Lump folder name under `.lumpcode/lumps/` (`[A-Za-z0-9_-]+`). */
export type LumpName = Tagged<string, 'LumpName'>;

/** Git commit SHA (full or abbreviated hex object id). */
export type CommitSha = Tagged<string, 'CommitSha'>;
