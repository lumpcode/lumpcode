import { describe, expect, it } from 'vitest';

import { parseAntigravityConversationId } from './parseAntigravityConversationId.js';

describe('parseAntigravityConversationId', () => {
    it('extracts conversation_id from --output-format json', () => {
        const stdout = '{"conversation_id":"055a398f-db14-4c5f-abbb-1bf03f8120a7","status":"SUCCESS","response":"OK\\n"}\n';
        expect(parseAntigravityConversationId(stdout)).toBe('055a398f-db14-4c5f-abbb-1bf03f8120a7');
    });

    it('extracts conversation_id from stream-json init, step_update, or result lines', () => {
        const fromInit = [
            'warning: notice',
            '{"event":"init","conversation_id":"c3b66b04-872b-4fbe-a3a4-058a026ef20a","init":{}}',
        ].join('\n');
        expect(parseAntigravityConversationId(fromInit)).toBe('c3b66b04-872b-4fbe-a3a4-058a026ef20a');

        const fromResult = '{"event":"result","result":{"conversation_id":"9ec58bfd-4d67-4f5e-83a5-9d907e9c6b1f","status":"SUCCESS"}}\n';
        expect(parseAntigravityConversationId(fromResult)).toBe('9ec58bfd-4d67-4f5e-83a5-9d907e9c6b1f');

        const fromStep = '{"event":"step_update","step_update":{"conversation_id":"d36a9ca3-254d-4ab4-8383-df04cec01a82"}}\n';
        expect(parseAntigravityConversationId(fromStep)).toBe('d36a9ca3-254d-4ab4-8383-df04cec01a82');
    });

    it('returns null when output has no non-empty conversation_id', () => {
        expect(parseAntigravityConversationId('')).toBeNull();
        expect(parseAntigravityConversationId('{"conversation_id":"  "}\n')).toBeNull();
        expect(parseAntigravityConversationId('plain text error\n')).toBeNull();
    });
});
