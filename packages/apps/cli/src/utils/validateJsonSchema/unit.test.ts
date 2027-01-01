import type { JsonObject } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { validateJsonSchema } from './main';

const PR_SCHEMA: JsonObject = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    meta: { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] },
  },
  required: ['title'],
};

describe.skip('validateJsonSchema', () => {
  it('returns the parsed data for a value that matches the schema', async () => {
    const value = { title: 'Fix', meta: { tag: 'bug' } };

    expect(await validateJsonSchema(PR_SCHEMA, value)).toEqual({ success: true, data: value });
  });

  it('fails with each issue prefixed by its dotted path', async () => {
    const result = await validateJsonSchema(PR_SCHEMA, { meta: { tag: 1 } });

    expect(result.success).toBe(false);
    expect(result.data).toEqual(expect.stringContaining('meta.tag'));
    expect(result.data).toEqual(expect.stringContaining('title'));
  });

  it('fails instead of throwing on a schema it cannot convert', async () => {
    const result = await validateJsonSchema({ type: 'not-a-type' }, 'x');

    expect(result).toEqual({ success: false, data: expect.stringContaining('not-a-type') });
  });

  it('accepts the JSON Schema a real Zod schema emits through ~standard.jsonSchema', async () => {
    const schema = z.object({ title: z.string(), labels: z.array(z.string()) });
    const emitted = schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as JsonObject;

    expect(await validateJsonSchema(emitted, { title: 'a', labels: ['b'] })).toEqual({
      success: true,
      data: { title: 'a', labels: ['b'] },
    });
    expect((await validateJsonSchema(emitted, { title: 'a', labels: [1] })).success).toBe(false);
  });
});
