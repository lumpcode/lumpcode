import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveBundledAssetPath } from './main';

describe('resolveBundledAssetPath', () => {
    it('returns the bundled path when it exists beside callerDir', async () => {
        const callerDir = await mkdtemp(join(tmpdir(), 'bundle-caller-'));
        const bundledDir = join(callerDir, 'schemas');
        await mkdir(bundledDir, { recursive: true });
        const bundledFile = join(bundledDir, 'test.schema.json');
        await writeFile(bundledFile, '{}', 'utf8');

        const resolved = resolveBundledAssetPath(
            callerDir,
            join('schemas', 'test.schema.json'),
            join('..', '..', 'schemas', 'test.schema.json'),
        );

        expect(resolved).toBe(bundledFile);
    });

    it('falls back to devSourceRelativePath when the bundled path is missing', async () => {
        const root = await mkdtemp(join(tmpdir(), 'bundle-dev-'));
        const callerDir = join(root, 'dist', 'utils');
        const devDir = join(root, 'schemas');
        await mkdir(callerDir, { recursive: true });
        await mkdir(devDir, { recursive: true });
        const devFile = join(devDir, 'test.schema.json');
        await writeFile(devFile, '{}', 'utf8');

        const resolved = resolveBundledAssetPath(
            callerDir,
            join('schemas', 'test.schema.json'),
            join('..', '..', 'schemas', 'test.schema.json'),
        );

        expect(resolved).toBe(devFile);
    });
});
