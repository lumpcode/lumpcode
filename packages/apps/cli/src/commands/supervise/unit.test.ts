import { describe, expect, it } from 'vitest';

import { command as superviseCommand } from './main';

describe('supervise command', () => {
    it('fails naming lumpcode start', async () => {
        const handle = superviseCommand.handlerMaker({ projectRoot: '/p', localConfigFolderPath: '/p/.lumpcode', globalConfigFolderPath: '/g' });
        const result = await handle({ options: { foreground: true }, arguments: {} });
        expect(result.success).toBe(false);
        expect(result.data.messages.join(' ')).toContain('lumpcode start');
    });
});
