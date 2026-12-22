/**
 * The id from the first `session` event of a `dsh headless --json` stream
 * (`{"type":"session","sessionId":"..."}`). Other and malformed lines are skipped.
 */
export function parseDshSessionId(stdout) {
    const text = typeof stdout === 'string' ? stdout : '';
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let event;
        try {
            event = JSON.parse(trimmed);
        } catch {
            continue;
        }
        if (event && typeof event === 'object' && event.type === 'session') {
            const id = typeof event.sessionId === 'string' ? event.sessionId.trim() : '';
            if (id) return id;
        }
    }
    return null;
}
