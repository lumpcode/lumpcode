import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach } from 'vitest';

/**
 * Call inside a `describe`: each test gets a fresh `mkdtemp` directory under `os.tmpdir()`,
 * removed after the test. Hooks registered after this call can already read the directory.
 */
export function useTempDir(prefix: string): () => string {
  let dir: string | undefined;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  });
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = undefined;
  });
  return () => {
    if (dir === undefined) throw new Error(`useTempDir('${prefix}'): read outside a test`);
    return dir;
  };
}
