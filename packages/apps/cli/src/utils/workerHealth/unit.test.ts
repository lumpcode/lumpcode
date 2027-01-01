import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { type Failure, failure, type Success, success } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createOrchestratorStatus, type GitProbeStatus } from '../orchestratorStatus';
import { createWorkerHealthTracker, deriveGitHealthStatus, type GitWriteProbe } from './main';

const T0 = Date.parse('2026-12-30T10:00:00.000Z');
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();
const SECOND = 1_000;
const MINUTE = 60_000;
const OK_LINE = 'git: ok (read + write)';

describe('deriveGitHealthStatus', () => {
  const ok: GitProbeStatus = { status: 'ok', checkedAt: at(0), lastOkAt: at(0) };
  const error: GitProbeStatus = { status: 'error', checkedAt: at(0), error: 'boom' };

  it.each([
    ['nothing checked', {}, 'unknown'],
    ['read ok, write not checked yet', { read: ok }, 'unknown'],
    ['read and write ok', { read: ok, write: ok }, 'ok'],
    ['read failed, write not checked', { read: error }, 'error'],
    ['read ok, write failed', { read: ok, write: error }, 'error'],
    ['read failed, last write ok', { read: error, write: ok }, 'error'],
  ] as const)('%s: %s', (_label, git, expected) => {
    expect(deriveGitHealthStatus(git)).toBe(expected);
  });
});

describe('createWorkerHealthTracker', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-health-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** A tracker over an in-memory status handle and a write probe answering `next`. */
  function setup() {
    const probes: Array<Parameters<GitWriteProbe>[0]> = [];
    const probe = { next: success(undefined) as Success<void> | Failure<string> };
    const probeWrite: GitWriteProbe = async (input) => {
      probes.push(input);
      return probe.next;
    };
    const logger = createSpyLogger();
    const status = createOrchestratorStatus({ filePath: path.join(dir, 'orchestrator.json') });
    const tracker = createWorkerHealthTracker({ projectRoot: '/repo', logger, status, probeWrite });
    const tick = (offsetMs: number, lsRemote: Success<unknown> | Failure<string> = success(new Map())) =>
      tracker.recordTick({ lsRemote, now: new Date(T0 + offsetMs) });
    const infos = () => logger.info.mock.calls.map(([message]) => message);
    return { probes, probe, logger, status, tracker, tick, infos };
  }

  it('first tick with ls-remote ok: probes write in the project root, records both ok, logs once; unchanged ticks stay silent', async () => {
    const { probes, logger, status, tracker, tick, infos } = setup();

    await tick(0);

    expect(probes).toHaveLength(1);
    expect(probes[0]?.cwd).toBe('/repo');
    const ok = { status: 'ok', checkedAt: at(0), lastOkAt: at(0) };
    expect(tracker.get()).toEqual({ git: { status: 'ok', read: ok, write: ok }, agents: [] });
    expect(status.get().health).toEqual(tracker.get());
    expect(infos()).toEqual([OK_LINE]);

    await tick(30 * SECOND);

    expect(probes).toHaveLength(1);
    expect(tracker.get().git?.read).toEqual({ status: 'ok', checkedAt: at(30 * SECOND), lastOkAt: at(30 * SECOND) });
    expect(infos()).toEqual([OK_LINE]);
    expect(logger.warnings).toEqual([]);
  });

  it('probes write again only once 5 minutes passed since the last write check', async () => {
    const { probes, tick } = setup();
    await tick(0);
    await tick(4 * MINUTE + 59 * SECOND);
    expect(probes).toHaveLength(1);
    await tick(5 * MINUTE);
    expect(probes).toHaveLength(2);
  });

  it('a failed ls-remote records a read error keeping lastOkAt, skips a due write probe, and warns once per message', async () => {
    const { probes, logger, tracker, tick } = setup();
    const unreachable = 'git ls-remote --heads origin failed: Could not resolve host: example.com';

    await tick(0, failure(unreachable));
    expect(probes).toHaveLength(0);
    expect(tracker.get().git).toEqual({ status: 'error', read: { status: 'error', checkedAt: at(0), error: unreachable } });
    expect(logger.warnings).toEqual([`git read check failed: ${unreachable}`]);

    await tick(30 * SECOND);
    expect(probes).toHaveLength(1);
    expect(tracker.get().git?.status).toBe('ok');

    await tick(6 * MINUTE, failure(unreachable));
    expect(probes).toHaveLength(1);
    expect(tracker.get().git).toMatchObject({
      status: 'error',
      read: { status: 'error', checkedAt: at(6 * MINUTE), lastOkAt: at(30 * SECOND), error: unreachable },
      write: { status: 'ok', lastOkAt: at(30 * SECOND) },
    });

    await tick(6 * MINUTE + 30 * SECOND, failure(unreachable));
    expect(logger.warnings).toHaveLength(2);
    const timedOut = 'git ls-remote timed out after 30000 ms';
    await tick(7 * MINUTE, failure(timedOut));
    expect(logger.warnings).toEqual([`git read check failed: ${unreachable}`, `git read check failed: ${unreachable}`, `git read check failed: ${timedOut}`]);
  });

  it('read recovery probes write on the same tick, inside the 5 minutes, and logs the recovery', async () => {
    const { probes, tracker, tick, infos } = setup();
    await tick(0);
    await tick(30 * SECOND, failure('Could not resolve host'));
    await tick(MINUTE);

    expect(probes).toHaveLength(2);
    expect(tracker.get().git).toMatchObject({ status: 'ok', write: { status: 'ok', checkedAt: at(MINUTE) } });
    expect(infos()).toEqual([OK_LINE, OK_LINE]);
  });

  it('read recovering while write still fails logs the read recovery once', async () => {
    const { probe, logger, tick, infos } = setup();
    probe.next = failure('Permission denied (publickey).');
    await tick(0);
    await tick(30 * SECOND, failure('Could not resolve host'));
    await tick(MINUTE);
    await tick(MINUTE + 30 * SECOND);

    expect(infos()).toEqual(['git read check ok']);
    expect(logger.warnings).toEqual(['git write check failed: Permission denied (publickey).', 'git read check failed: Could not resolve host']);
  });

  it('a failed write probe: error with its message and lastOkAt, warned once while unchanged, recovered by the next ok probe', async () => {
    const { probe, logger, tracker, tick, infos } = setup();
    await tick(0);
    probe.next = failure('remote: Permission to acme/app.git denied to deploy-key.');

    await tick(5 * MINUTE);
    expect(tracker.get().git).toMatchObject({
      status: 'error',
      read: { status: 'ok' },
      write: { status: 'error', checkedAt: at(5 * MINUTE), lastOkAt: at(0), error: 'remote: Permission to acme/app.git denied to deploy-key.' },
    });
    await tick(10 * MINUTE);
    expect(logger.warnings).toEqual(['git write check failed: remote: Permission to acme/app.git denied to deploy-key.']);

    probe.next = success(undefined);
    await tick(15 * MINUTE);
    expect(tracker.get().git).toMatchObject({ status: 'ok', write: { status: 'ok', lastOkAt: at(15 * MINUTE) } });
    expect(infos()).toEqual([OK_LINE, OK_LINE]);
  });

  it('requestWriteProbe: the next tick probes inside the 5 minutes, once', async () => {
    const { probes, tracker, tick } = setup();
    await tick(0);
    tracker.requestWriteProbe();
    await tick(30 * SECOND);
    expect(probes).toHaveLength(2);
    await tick(MINUTE);
    expect(probes).toHaveLength(2);
  });

  it('recordPushed records write ok at pushedAt, recovers a write error, and restarts the 5 minutes from it', async () => {
    const { probe, probes, status, tracker, tick, infos } = setup();
    await tick(0);
    probe.next = failure('Permission denied (publickey).');
    await tick(5 * MINUTE);
    probe.next = success(undefined);

    await tracker.recordPushed(at(6 * MINUTE));

    expect(tracker.get().git).toMatchObject({ status: 'ok', write: { status: 'ok', checkedAt: at(6 * MINUTE), lastOkAt: at(6 * MINUTE) } });
    expect(tracker.get().git?.write?.error).toBeUndefined();
    expect(status.get().health).toEqual(tracker.get());
    expect(infos()).toEqual([OK_LINE, OK_LINE]);
    await tick(10 * MINUTE + 59 * SECOND);
    expect(probes).toHaveLength(2);
    await tick(11 * MINUTE);
    expect(probes).toHaveLength(3);
  });

  /** A tracker whose write probe waits until `release(result)`. */
  function setupHeld() {
    const probes: Array<(result: Success<void> | Failure<string>) => void> = [];
    const tracker = createWorkerHealthTracker({
      projectRoot: '/repo',
      logger: createSpyLogger(),
      probeWrite: () => new Promise((resolve) => probes.push(resolve)),
    });
    const tick = (offsetMs: number) => tracker.recordTick({ lsRemote: success(new Map()), now: new Date(T0 + offsetMs) });
    return { probes, tracker, tick };
  }

  it('a push recorded while a write probe runs is not overwritten by the probe result', async () => {
    const { probes, tracker, tick } = setupHeld();
    const ticked = tick(0);
    await vi.waitFor(() => expect(probes).toHaveLength(1));

    const pushed = tracker.recordPushed(at(10 * SECOND));
    probes[0]?.(failure('Connection reset by peer'));
    await Promise.all([ticked, pushed]);

    expect(tracker.get().git).toMatchObject({ status: 'ok', write: { status: 'ok', checkedAt: at(10 * SECOND), lastOkAt: at(10 * SECOND) } });
  });

  it('requestWriteProbe while a write probe runs still makes the next tick probe', async () => {
    const { probes, tracker, tick } = setupHeld();
    const first = tick(0);
    await vi.waitFor(() => expect(probes).toHaveLength(1));
    tracker.requestWriteProbe();
    probes[0]?.(success(undefined));
    await first;

    const second = tick(30 * SECOND);
    await vi.waitFor(() => expect(probes).toHaveLength(2));
    probes[1]?.(success(undefined));
    await second;
  });
});
