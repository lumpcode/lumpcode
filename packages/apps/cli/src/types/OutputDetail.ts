/** Live-feed loudness for agent session presenters. Not a core type. */
export type OutputDetail = 'loud' | 'quiet';

/** Optional `outputDetail` module option (read from lumpVariables until agent-config). */
export type OutputDetailVariables = {
    outputDetail?: OutputDetail;
};
