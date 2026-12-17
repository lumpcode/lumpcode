import { describe, expect, it } from 'vitest';

import { checkGitVersionOutput } from './main';

describe('checkGitVersionOutput', () => {
    it.each(['git version 2.33.0', 'git version 2.40.1', 'git version 2.39.3 (Apple Git-145)', 'git version 3.0'])('accepts %s', (output) => {
        expect(checkGitVersionOutput(output).success).toBe(true);
    });

    it('refuses 2.31.1 and names the installed version and the minimum', () => {
        const checked = checkGitVersionOutput('git version 2.31.1\n');
        expect(checked.success).toBe(false);
        expect(checked.data).toContain('2.31.1');
        expect(checked.data).toContain('2.33.0');
    });

    it('refuses an output it cannot read', () => {
        expect(checkGitVersionOutput('not git').success).toBe(false);
    });
});
