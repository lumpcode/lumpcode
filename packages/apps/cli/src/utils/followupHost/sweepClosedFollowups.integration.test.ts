import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger, type SpyLogger } from '../../testing/createSpyLogger';
import {
  createFollowupHostProject,
  type FollowupHostModuleForTest,
  type FollowupHostProject,
  loadFollowupHostModule,
} from '../../testing/followupHostProject';
import { execGit } from '../execGit';
import { getGitCommitMessage } from '../getGitCommitMessage';

const ID = 'le-sweep0001';
const HOUR = 60 * 60_000;

/** A pushed context record entry as the handover writes it. */
const contextEntry = (name: string, pushed: boolean) => ({ context: { name, variables: {} }, result: { message: name }, pushed });

// followup-host: unskip in the impl stage.
describe.skip('sweepClosedFollowups', () => {
  let p: FollowupHostProject;
  let mod: FollowupHostModuleForTest;
  let logger: SpyLogger;

  beforeEach(async () => {
    mod = await loadFollowupHostModule();
    p = await createFollowupHostProject({ prefix: 'followup-sweep-' });
    logger = createSpyLogger();
  });

  afterEach(async () => {
    await p.cleanup();
  });

  function remoteHeads(): Map<string, string> {
    const heads = new Map<string, string>();
    for (const line of execGit('ls-remote --heads origin', p.projectRoot).split('\n')) {
      const [sha, ref] = line.trim().split(/\s+/);
      if (sha && ref?.startsWith('refs/heads/')) heads.set(ref.slice('refs/heads/'.length), sha);
    }
    return heads;
  }

  const sweep = (input: { heads?: Map<string, string>; lsRemoteStartedAt?: number } = {}) => mod.sweepClosedFollowups({
    ...p.worker,
    projectRoot: p.projectRoot,
    logger,
    remoteHeads: input.heads ?? remoteHeads(),
    lsRemoteStartedAt: input.lsRemoteStartedAt ?? Date.now(),
  });

  function pushWorkBranch(): void {
    execGit(`switch -q -c ${p.workBranch}`, p.projectRoot);
    execGit('commit -q --allow-empty -m work', p.projectRoot);
    execGit(`push -q origin ${p.workBranch}`, p.projectRoot);
    execGit('switch -q main', p.projectRoot);
  }

  /** Lands the marker of context `name` on origin/main from another clone: the local tracking ref stays behind. */
  function mergeMarkerElsewhere(name: string): void {
    const clone = path.join(p.filesDir, 'clone');
    execGit(`clone -q ${JSON.stringify(p.remoteDir)} ${JSON.stringify(clone)}`, p.filesDir);
    execGit('config user.email "a@example.com"', clone);
    execGit('config user.name "A"', clone);
    execGit(`commit -q --allow-empty -m ${JSON.stringify(getGitCommitMessage({ lumpName: 'fl', contextName: name }))}`, clone);
    execGit('push -q origin main', clone);
  }

  function mergeMarkerHere(name: string): void {
    execGit(`commit -q --allow-empty -m ${JSON.stringify(getGitCommitMessage({ lumpName: 'fl', contextName: name }))}`, p.projectRoot);
    execGit('push -q origin main', p.projectRoot);
  }

  const pushedRecord = (overrides: Record<string, unknown> = {}) => p.writeRecord(ID, {
    pushed: true,
    contexts: [contextEntry('a', true)],
    startedAt: new Date(Date.now() - HOUR).toISOString(),
    ...overrides,
  });
  const closeReason = async () => ((await p.readRecord(ID))?.closeRequest as { reason?: string } | undefined)?.reason;

  it('a pushed workBranch gone from the remote snapshot requests close with branchDeleted', async () => {
    await pushedRecord();
    await sweep();
    expect(await closeReason()).toBe('branchDeleted');
  });

  it('never closes as branchDeleted a record created at or after the ls-remote started (snapshot race)', async () => {
    const lsRemoteStartedAt = Date.now() - HOUR;
    await pushedRecord({ startedAt: new Date(lsRemoteStartedAt).toISOString() });
    await sweep({ lsRemoteStartedAt });
    expect(await closeReason()).toBeUndefined();

    await pushedRecord({ startedAt: new Date(lsRemoteStartedAt + 1).toISOString() });
    await sweep({ lsRemoteStartedAt });
    expect(await closeReason()).toBeUndefined();
  });

  it('every pushed context finished on origin/<baseBranch> requests close with merged', async () => {
    pushWorkBranch();
    mergeMarkerHere('a');
    await pushedRecord();
    await sweep();
    expect(await closeReason()).toBe('merged');
  });

  it('notPushed contexts play no part in merged', async () => {
    pushWorkBranch();
    mergeMarkerHere('a');
    await pushedRecord({ contexts: [contextEntry('a', true), contextEntry('b', false)] });
    await sweep();
    expect(await closeReason()).toBe('merged');
  });

  it('leaves alone a pushed branch still open, a notPushed record, and a record already closing', async () => {
    pushWorkBranch();
    await pushedRecord();
    await sweep();
    expect(await closeReason()).toBeUndefined();

    await p.writeRecord(ID, { pushed: false, startedAt: new Date(Date.now() - HOUR).toISOString() });
    execGit(`push -q origin --delete ${p.workBranch}`, p.projectRoot);
    await sweep();
    expect(await closeReason()).toBeUndefined();

    await pushedRecord({ closeRequest: { reason: 'closed', requestedAt: new Date(0).toISOString() } });
    await sweep();
    expect((await p.readRecord(ID))?.closeRequest).toEqual({ reason: 'closed', requestedAt: new Date(0).toISOString() });
  });

  it('an unchanged baseBranch is not refreshed: no network call is made', async () => {
    await pushedRecord();
    const heads = remoteHeads();
    execGit(`remote set-url origin ${JSON.stringify(path.join(p.filesDir, 'no-such-remote'))}`, p.projectRoot);

    await sweep({ heads });

    expect(await closeReason()).toBe('branchDeleted');
    expect(logger.warnings).toEqual([]);
  });

  it('a moved baseBranch is refreshed before the statuses are read', async () => {
    pushWorkBranch();
    mergeMarkerElsewhere('a');
    await pushedRecord();

    await sweep();

    expect(await closeReason()).toBe('merged');
    expect(execGit('rev-parse origin/main', p.projectRoot)).toBe(remoteHeads().get('main'));
  });

  it('a failed refresh of a moved baseBranch warns and skips the records on it', async () => {
    await pushedRecord();
    const heads = remoteHeads();
    heads.set('main', 'f'.repeat(40));
    execGit(`remote set-url origin ${JSON.stringify(path.join(p.filesDir, 'no-such-remote'))}`, p.projectRoot);

    await sweep({ heads });

    expect(await closeReason()).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('main'))).toBe(true);
  });

  it('does nothing without pushed records', async () => {
    execGit(`remote set-url origin ${JSON.stringify(path.join(p.filesDir, 'no-such-remote'))}`, p.projectRoot);
    const heads = new Map([['main', 'f'.repeat(40)]]);
    await sweep({ heads });
    expect(logger.warnings).toEqual([]);
  });
});
