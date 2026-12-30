import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { useTempDir } from './useTempDir';

describe('useTempDir', () => {
  const seen: string[] = [];
  const tempDir = useTempDir('use-temp-dir-');
  let seededBeforeTest = false;

  beforeEach(async () => {
    await fs.writeFile(path.join(tempDir(), 'seed.txt'), 'seed');
    seededBeforeTest = true;
  });

  afterAll(async () => {
    for (const dir of seen) {
      await expect(fs.access(dir)).rejects.toThrow();
    }
  });

  it('creates a prefixed directory under os.tmpdir() that later hooks can seed', async () => {
    seen.push(tempDir());
    expect(seededBeforeTest).toBe(true);
    expect(path.dirname(tempDir())).toBe(os.tmpdir());
    expect(path.basename(tempDir())).toMatch(/^use-temp-dir-/);
    expect(await fs.readFile(path.join(tempDir(), 'seed.txt'), 'utf8')).toBe('seed');
  });

  it('gives each test a new directory and removes the previous one', async () => {
    seen.push(tempDir());
    expect(seen[1]).not.toBe(seen[0]);
    await expect(fs.access(seen[0]!)).rejects.toThrow();
  });
});

describe('useTempDir outside a test', () => {
  const tempDir = useTempDir('use-temp-dir-outside-');
  const readAtCollection = (() => {
    try {
      return tempDir();
    } catch (error) {
      return error;
    }
  })();

  it('throws when the getter is read outside a test', () => {
    expect(readAtCollection).toBeInstanceOf(Error);
    expect((readAtCollection as Error).message).toContain("useTempDir('use-temp-dir-outside-')");
  });
});
