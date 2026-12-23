/**
 * The `config.ts` examples of the followup author guide (`DOCS/author/followups.md`), the coordinator
 * lump included, compile against the shipped `lumpcode` API.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { semanticErrors } from './testing/semanticErrors';

const GUIDE = path.join(__dirname, '..', '..', '..', 'apps', 'cli', 'DOCS', 'author', 'followups.md');

/** Fenced ```ts blocks whose info string names a `config.ts`: the guide's whole lump configs. */
function configExamples(markdown: string): Array<{ title: string; source: string }> {
  return [...markdown.matchAll(/^```ts (\S*config\.ts)\n([\s\S]*?)^```/gm)].map(([, title = '', source = '']) => ({ title, source }));
}

describe('followup guide examples (docs)', () => {
  const examples = configExamples(readFileSync(GUIDE, 'utf8'));

  it('has the first followup and the coordinator lump', () => {
    expect(examples.map((e) => e.title)).toEqual([
      '.lumpcode/lumps/tickets/config.ts',
      '.lumpcode/lumps/coordinator/config.ts',
    ]);
  });

  it.each(examples)('$title compiles', ({ source }) => {
    expect(semanticErrors(source, '__followup_docs_probe__.ts')).toEqual([]);
  }, 60_000);
});
