import { describe, expect, it } from 'vitest';

import { parseConcatenatedJson } from './github';

describe('parseConcatenatedJson (gh api --paginate output)', () => {
  it('reads one merged array and back-to-back page arrays alike', () => {
    expect(parseConcatenatedJson('[{"id":1},{"id":2}]\n')).toEqual([[{ id: 1 }, { id: 2 }]]);
    expect(parseConcatenatedJson('[{"id":1}][]\n[{"id":2}]')).toEqual([[{ id: 1 }], [], [{ id: 2 }]]);
  });

  it('ignores brackets, braces and escaped quotes inside strings', () => {
    const page = [{ id: 1, body: 'see ][ and {"} \\ here' }];
    expect(parseConcatenatedJson(`${JSON.stringify(page)}${JSON.stringify(page)}`)).toEqual([page, page]);
  });

  it('throws on text outside JSON values and on truncated output', () => {
    expect(() => parseConcatenatedJson('[]oops')).toThrow(/invalid JSON/);
    expect(() => parseConcatenatedJson('[{"id":1}')).toThrow(/truncated JSON/);
    expect(() => parseConcatenatedJson('[{"body":"]')).toThrow(/truncated JSON/);
  });
});
