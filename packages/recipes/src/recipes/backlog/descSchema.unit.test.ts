import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('backlog desc.yml schema', () => {
    it('gives the generic backlog schema stages and a deprecated workflow alias', async () => {
        const schema = await readSchema('backlogDesc.schema.json');

        expect(schema.properties.stages?.type).toBe('array');
        expect(schema.properties.workflow?.deprecated).toBe(true);
        expect(schema.properties.workflow?.description).toMatch(/stages/);
    });
});

async function readSchema(name: string): Promise<{
    properties: {
        stages?: { type?: string; items?: { enum?: string[] } };
        workflow?: { deprecated?: boolean; description?: string };
    };
}> {
    const schemaPath = path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../schemas',
        name,
    );
    return JSON.parse(await readFile(schemaPath, 'utf-8')) as {
        properties: {
            stages?: { type?: string; items?: { enum?: string[] } };
            workflow?: { deprecated?: boolean; description?: string };
        };
    };
}
