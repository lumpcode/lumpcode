import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execGit } from '../execGit';
import { probeGitWriteAccess } from './main';

const PROBE_REF = 'refs/heads/__lumpcode_access_probe__';

describe('probeGitWriteAccess', () => {
  let dir: string;
  let remoteDir: string;
  let cloneDir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-write-probe-'));
    remoteDir = path.join(dir, 'remote.git');
    cloneDir = path.join(dir, 'clone');
    execGit(`init -q --bare -b main "${remoteDir}"`, dir);
    execGit(`clone -q "${remoteDir}" "${cloneDir}"`, dir);
    execGit('config user.email "probe@example.com"', cloneDir);
    execGit('config user.name "Probe"', cloneDir);
    execGit('commit -q --allow-empty -m init', cloneDir);
    execGit('push -q origin HEAD:main', cloneDir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const remoteRefs = () => execGit('for-each-ref --format="%(refname) %(objectname)"', remoteDir);

  /** A `receivepack` program standing in for a server that refuses or hangs on `git-receive-pack`. */
  async function useReceivePack(script: string): Promise<void> {
    const file = path.join(dir, 'receive-pack.sh');
    await fs.writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    execGit(`config remote.origin.receivepack "${file}"`, cloneDir);
  }

  it.skip('a writable remote without the probe ref: ok, and no ref is created, updated or deleted', async () => {
    const before = remoteRefs();
    expect(await probeGitWriteAccess({ cwd: cloneDir })).toEqual({ success: true, data: undefined });
    expect(remoteRefs()).toBe(before);
    expect(before).not.toContain(PROBE_REF);
  });

  it.skip('a remote that has the probe ref (dry run exits 0): ok, and the ref stays', async () => {
    execGit(`push -q origin HEAD:${PROBE_REF}`, cloneDir);
    const before = remoteRefs();
    expect((await probeGitWriteAccess({ cwd: cloneDir })).success).toBe(true);
    expect(remoteRefs()).toBe(before);
    expect(before).toContain(PROBE_REF);
  });

  it.skip('an unreachable origin: a Failure with the trimmed stderr', async () => {
    execGit(`remote set-url origin "${path.join(dir, 'missing.git')}"`, cloneDir);
    const result = await probeGitWriteAccess({ cwd: cloneDir });
    expect(result.success).toBe(false);
    expect(result.data).toContain('missing.git');
    expect(result.data).toBe(String(result.data).trim());
  });

  it.skip('a remote refusing receive-pack (read-only token or key): a Failure with its message', async () => {
    await useReceivePack(`echo "ERROR: Permission to acme/app.git denied to deploy-key." >&2\nexit 1`);
    const before = remoteRefs();
    const result = await probeGitWriteAccess({ cwd: cloneDir });
    expect(result.success).toBe(false);
    expect(result.data).toContain('Permission to acme/app.git denied to deploy-key.');
    expect(remoteRefs()).toBe(before);
  });

  it.skip('a hung remote: a timed-out Failure after timeoutMs', async () => {
    await useReceivePack('sleep 30');
    const startedAt = Date.now();
    const result = await probeGitWriteAccess({ cwd: cloneDir, timeoutMs: 300 });
    expect(result.success).toBe(false);
    expect(result.data).toContain('timed out');
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });
});
