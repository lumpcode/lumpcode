import { describe, expect, it } from 'vitest';

import { parseDshSessionId } from './parseDshSessionId.js';

describe('parseDshSessionId', () => {
    it('reads the id from the opening session event', () => {
        const stdout = [
            '{"type":"session","sessionId":"session-abc","cwd":"/workspace"}',
            '{"type":"text","text":"OK"}',
            '{"type":"final","sessionId":"session-abc","reason":"stop","text":"OK"}',
        ].join('\n');
        expect(parseDshSessionId(stdout)).toBe('session-abc');
    });

    it('skips non-session and malformed lines and returns the first id', () => {
        const stdout = [
            'not json',
            '{"type":"final","sessionId":"session-final"}',
            '{"type":"session","sessionId":""}',
            '{"type":"session","sessionId":"session-first"}',
            '{"type":"session","sessionId":"session-second"}',
        ].join('\r\n');
        expect(parseDshSessionId(stdout)).toBe('session-first');
    });

    it('returns null without a session id', () => {
        expect(parseDshSessionId('')).toBeNull();
        expect(parseDshSessionId(undefined)).toBeNull();
        expect(parseDshSessionId('{"type":"status"}\n')).toBeNull();
    });
});
