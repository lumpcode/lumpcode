function tryParseJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function conversationIdFromEvent(parsed) {
    if (parsed == null || typeof parsed !== 'object') return null;
    const candidates = [
        parsed.conversation_id,
        parsed.result?.conversation_id,
        parsed.step_update?.conversation_id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string') {
            const id = candidate.trim();
            if (id) return id;
        }
    }
    return null;
}

/**
 * Extract an Antigravity (`agy`) `conversation_id` from JSON or NDJSON (`stream-json`) stdout.
 */
export function parseAntigravityConversationId(stdout) {
    const text = (stdout ?? '').trim();
    if (!text) return null;

    const whole = tryParseJson(text);
    if (whole != null) {
        const fromWhole = conversationIdFromEvent(whole);
        if (fromWhole) return fromWhole;
    }

    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = tryParseJson(trimmed);
        const found = conversationIdFromEvent(parsed);
        if (found) return found;
    }

    return null;
}
