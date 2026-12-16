/** A group's cron: one expression, an IANA timezone (omitted = UTC). */
export type GroupCron = {
    expression: string;
    timezone?: string;
};

/**
 * `.lumpcode/groups/<id>.{json,yml,yaml}`: which lumps a cron fires, with weights (decision 13).
 * Read by the orchestrator's tick with `git show`, kept only on the branch it names.
 */
export type GroupConfig = {
    $schema?: string;
    /** Exact, no glob; must equal the branch the file is read from. */
    discoveryBranch: string;
    /** Lump-name globs; omitted = every lump. */
    include?: string[];
    /** Lump-name globs. */
    exclude?: string[];
    /** Exact lump names, integers 1 to 10; a missing lump weighs 1 (its due items per cycle). */
    weights?: Record<string, number>;
    /** A string is `{ expression }` in UTC; omitted = every 5 minutes. */
    cron?: string | GroupCron;
    /** Stops the group from firing. */
    disabled?: boolean;
};
