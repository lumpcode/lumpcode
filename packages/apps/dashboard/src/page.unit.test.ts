import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { renderDashboardDocument, renderDashboardView } from './page';
import { SNAPSHOT_STALE_AFTER_MS, STATUS_POLL_INTERVAL_MS } from './snapshotTiming';
import type { DashboardStatus, DashboardView } from './types';

const idleStatus: DashboardStatus = {
  projectName: 'acme',
  state: 'stopped',
  notes: [],
  processes: { supervisor: { up: false }, orchestrator: { up: false } },
  capacity: { running: 0, queued: 0, maxParallelRun: 1, runLumpExecutions: 0 },
  groups: [],
  watchedBranches: [],
  discoveryWorktreeSlots: [],
  dueQueue: { queued: [], running: [] },
  executionQueue: { queued: [], running: [] },
};

const richStatus: DashboardStatus = {
  projectName: 'acme',
  state: 'running',
  notes: [],
  processes: { supervisor: { up: true, pid: 42, cliVersion: '0.12.0' }, orchestrator: { up: true, pid: 43, cliVersion: '0.12.0' } },
  capacity: { running: 1, queued: 1, maxParallelRun: 2, runLumpExecutions: 1 },
  groups: [
    { id: 'global', discoveryBranch: 'dev', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok', nextFireAt: '2026-12-16T12:05:00.000Z', lastFiredAt: '2026-12-16T12:00:00.000Z' },
    { id: 'default', discoveryBranch: 'dev', implicit: true, cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok' },
    { id: 'broken', discoveryBranch: 'dev', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'invalidFile', error: 'cron: invalid <expr>' },
  ],
  watchedBranches: [{ branch: 'dev', remoteSha: '0123456789abcdef' }],
  discoveryWorktreeSlots: [
    { index: 0, branch: 'dev', refreshedSha: '0123456789abcdef', held: false },
    { index: 1, branch: 'release', held: true, lastMoveError: { branch: 'release', at: '2026-12-16T11:59:00.000Z', error: 'refreshCommand failed' } },
  ],
  dueQueue: {
    queued: [{ id: 'cron-global-20261216T120000Z-1', groupId: 'global', lumpName: 'qol', dueAt: '2026-12-16T12:00:00.000Z', position: 1 }],
    running: [],
  },
  executionQueue: {
    queued: [{ id: 'le-queued', lumpName: 'docs', contextNames: ['page-a'], discoveryBranch: 'dev', branch: 'lump/docs/queued', origin: 'worker', groupId: 'global', position: 1 }],
    running: [
      { id: 'le-running', lumpName: 'backlog', contextNames: ['ctx-a', 'ctx-b'], discoveryBranch: 'dev', branch: 'lump/backlog/running', origin: 'worker', groupId: 'global', pid: 99, ownerAlive: true, startedAt: '2026-12-16T12:00:30.000Z' },
      { id: 'le-manual', lumpName: 'backlog', contextNames: ['ctx-c'], discoveryBranch: 'dev', branch: 'lump/backlog/manual', origin: 'run', pid: 100, ownerAlive: true },
    ],
  },
};

function view(overrides: DashboardView = {}): DashboardView {
  return overrides;
}

describe('dashboard page', () => {
  it('copies the website color tokens onto the page', () => {
    const cssPath = fileURLToPath(new URL('../../website/app/assets/css/main.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8');
    const root = css.match(/:root \{[^}]*\}/)?.[0];
    expect(root).toBeTruthy();
    const html = renderDashboardDocument(view(), 0);
    expect(html).toContain(root);
    expect(html).toContain('Lumpcode Worker Dashboard');
    expect(html).not.toContain('data:image/png');
    expect(html).not.toContain('3rem 3rem');
    expect(html).toContain(`const pollMs = ${STATUS_POLL_INTERVAL_MS}`);
    expect(html).toContain("fetch('/view'");
    expect(html).not.toMatch(/<button/i);
    expect(html).not.toMatch(/<form/i);
  });

  it('uses the website lumpfish on a flat background', () => {
    const cssPath = fileURLToPath(new URL('../../website/app/assets/css/main.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8');
    const vuePath = fileURLToPath(new URL('../../website/app/components/Lumpfish.vue', import.meta.url));
    const vue = readFileSync(vuePath, 'utf8');
    const paths = [...vue.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1] ?? '');
    expect(paths.length).toBeGreaterThan(0);

    const html = renderDashboardDocument(view(), 0);
    expect(html).not.toContain('radial-gradient');
    expect(html).not.toContain('background-attachment');
    expect(html).not.toContain('linear-gradient(rgb(56 176 171 / 4%) 1px');
    expect(html).not.toContain('is-animated');
    expect(html).not.toContain('@keyframes');
    expect(html).not.toMatch(/<img\b/i);

    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(header).toContain('<svg class="lumpfish"');
    expect(header).toContain('aria-hidden="true"');
    expect(header).not.toContain('<style');
    expect(header).not.toContain('#3cb4ad');
    for (const path of paths) {
      expect(header).toContain(`d="${path}"`);
    }

    const icon = html.match(/<link rel="icon" type="image\/svg\+xml" href="([^"]+)">/)?.[1];
    expect(icon?.startsWith('data:image/svg+xml,')).toBe(true);
    const favicon = decodeURIComponent((icon ?? '').slice('data:image/svg+xml,'.length));
    expect(favicon).toContain('<svg class="lumpfish"');
    expect(favicon).toContain('<style>');
    expect(favicon).not.toContain('is-animated');
    const root = css.match(/:root \{[^}]*\}/)?.[0] ?? '';
    for (const name of ['--fish-body', '--fish-shade', '--fish-dark', '--fish-deep', '--fish-eye']) {
      const declaration = root.match(new RegExp(`${name}: [^;]+;`))?.[0];
      expect(declaration).toBeTruthy();
      expect(favicon).toContain(declaration);
    }
    for (const path of paths) {
      expect(favicon).toContain(`d="${path}"`);
    }
  });

  it('shows a stopped worker with empty sections', () => {
    const html = renderDashboardView({ fetchedAt: '2026-12-16T12:00:00.000Z', status: idleStatus }, Date.parse('2026-12-16T12:00:01.000Z'));
    expect(html).toContain('acme');
    expect(html).toContain('Worker: stopped.');
    expect(html).toContain('<span>Process</span> down');
    expect(html).not.toContain('Supervisor');
    expect(html).not.toContain('Orchestrator');
    expect(html).toContain('0 / 1 worker runs active, 0 queued.');
    expect(html).toContain('No group: only lumpcode run starts work.');
  });

  it('renders health, capacity, groups, discovery worktrees and runs from a worker-status snapshot', () => {
    const html = renderDashboardView({ fetchedAt: '2026-12-16T12:00:00.000Z', status: richStatus }, Date.parse('2026-12-16T12:00:01.000Z'));
    expect(html).toContain('Worker: running.');
    expect(html).toContain('<span>Process</span> up (pid 42, CLI 0.12.0)');
    expect(html).not.toContain('Supervisor');
    expect(html).not.toContain('Orchestrator');
    expect(html).not.toContain('LumpExecution');
    expect(html).toContain('1 / 2 worker runs active, 1 queued. 1 lumpcode run apart (not counted).');
    expect(html).toContain('<span>global</span> on dev, */5 * * * * UTC: ok, next fire 2026-12-16T12:05:00.000Z, last fire 2026-12-16T12:00:00.000Z');
    expect(html).toContain('<span>default</span> on dev, implicit, */5 * * * * UTC: ok');
    expect(html).toContain('invalidFile, cron: invalid &lt;expr&gt;');
    expect(html).toContain('<span>dev</span> at 0123456789ab');
    expect(html).toContain('<span>Worktree 0 (main)</span> dev at 0123456789ab, free');
    expect(html).toContain('<span>Worktree 1</span> release at unknown sha, held; last move to release failed at 2026-12-16T11:59:00.000Z: refreshCommand failed');
    expect(html).toContain('<h2>Discovery worktrees</h2>');
    expect(html).toContain('<h2>Waiting to plan</h2>');
    expect(html).toContain('<h2>Runs</h2>');
    expect(html).toContain('1. <span>cron-global-20261216T120000Z-1</span> qol (group global) due 2026-12-16T12:00:00.000Z');
    expect(html).toContain('<span>le-running</span> backlog (ctx-a, ctx-b) on dev → lump/backlog/running (group global), since 2026-12-16T12:00:30.000Z, pid 99');
    expect(html).toContain('<span>le-manual</span> backlog (ctx-c) on dev → lump/backlog/manual (lumpcode run)');
    expect(html).toContain('1. <span>le-queued</span> docs (page-a)');
    expect(html).not.toContain('undefined');
    expect(html).not.toMatch(/<button/i);
  });

  it('shows the worker notes, the should-run one first', () => {
    const html = renderDashboardView({
      status: { ...idleStatus, state: 'shouldRunButDoesNot', notes: ['the worker should run but does not: run `lumpcode start`'] },
    }, 0);
    expect(html).toContain('<p class="note">the worker should run but does not: run `lumpcode start`</p>');
    expect(html).toContain('Worker: not running, but it should');
  });

  describe('Health card', () => {
    const render = (status: DashboardStatus) => renderDashboardView({ status }, 0);
    /** The Health card's HTML; it must come right after the Processes card. */
    function healthCard(html: string): string {
      const start = html.indexOf('<section class="card"><h2>Health</h2>');
      expect(start).toBeGreaterThan(html.indexOf('<h2>Processes</h2>'));
      const end = html.indexOf('</section>', start);
      expect(html.indexOf('<h2>Capacity</h2>')).toBeGreaterThan(end);
      return html.slice(start, end);
    }
    const ok = { status: 'ok' as const, checkedAt: '2026-12-16T12:00:00.000Z', lastOkAt: '2026-12-16T12:00:00.000Z' };

    it.skip('without health: Git not checked yet', () => {
      expect(healthCard(render(idleStatus))).toContain('not checked yet');
    });

    it.skip('Git ok with read and write timestamps', () => {
      const card = healthCard(render({ ...richStatus, health: { git: { status: 'ok', read: ok, write: { ...ok, checkedAt: '2026-12-16T11:58:00.000Z' } }, agents: [] } }));
      expect(card).toContain('ok');
      expect(card).toContain('2026-12-16T12:00:00.000Z');
      expect(card).toContain('2026-12-16T11:58:00.000Z');
      expect(card).not.toContain('error');
    });

    it.skip('Git unknown until the write check ran', () => {
      const card = healthCard(render({ ...idleStatus, health: { git: { status: 'unknown', read: ok }, agents: [] } }));
      expect(card).toContain('unknown');
      expect(card).toContain('not checked');
    });

    it.skip('Git error: the escaped error and last ok in the card, the top note above every card', () => {
      const note = 'git write check failed: remote: <denied> to deploy-key';
      const html = render({
        ...idleStatus,
        notes: [note],
        health: { git: { status: 'error', read: ok, write: { status: 'error', checkedAt: '2026-12-16T12:00:00.000Z', lastOkAt: '2026-12-16T11:50:00.000Z', error: 'remote: <denied> to deploy-key' } }, agents: [] },
      });
      const card = healthCard(html);
      expect(card).toContain('error');
      expect(card).toContain('remote: &lt;denied&gt; to deploy-key');
      expect(card).toContain('last ok 2026-12-16T11:50:00.000Z');
      expect(html.indexOf('<p class="note">git write check failed: remote: &lt;denied&gt; to deploy-key</p>')).toBeLessThan(html.indexOf('<h2>Processes</h2>'));
    });

    it.skip('lists each agent with its status, detail or message, checkedAt, and last ok when failing', () => {
      const card = healthCard(render({
        ...idleStatus,
        health: {
          git: { status: 'ok', read: ok, write: ok },
          agents: [
            { command: 'claude', status: 'ok', checkedAt: '2026-12-16T12:01:00.000Z', detail: 'v2.1.0' },
            { command: 'codex', status: 'error', checkedAt: '2026-12-16T12:02:00.000Z', lastOkAt: '2026-12-16T11:00:00.000Z', message: 'not logged in' },
          ],
        },
      }));
      expect(card).toContain('claude');
      expect(card).toContain('v2.1.0');
      expect(card).toContain('2026-12-16T12:01:00.000Z');
      expect(card).toContain('codex');
      expect(card).toContain('not logged in');
      expect(card).toContain('2026-12-16T12:02:00.000Z');
      expect(card).toContain('last ok 2026-12-16T11:00:00.000Z');
    });
  });

  it('keeps the last status beside a failure note under 30 seconds', () => {
    const fetchedAt = '2026-10-12T12:00:00.000Z';
    const html = renderDashboardView({
      fetchedAt,
      readError: 'disk failed',
      status: idleStatus,
    }, Date.parse(fetchedAt) + SNAPSHOT_STALE_AFTER_MS - 1);
    expect(html).toContain('Status read failed: disk failed.');
    expect(html).toContain(`Last success: ${fetchedAt}.`);
    expect(html).toContain('acme');
    expect(html).not.toContain('seconds old');
  });

  it('shows the stale warning with the read error at 30 seconds', () => {
    const fetchedAt = '2026-10-12T12:00:00.000Z';
    const html = renderDashboardView({
      fetchedAt,
      readError: 'still failing',
      status: idleStatus,
    }, Date.parse(fetchedAt) + SNAPSHOT_STALE_AFTER_MS);
    expect(html).toContain(`at least ${SNAPSHOT_STALE_AFTER_MS / 1000} seconds old`);
    expect(html).toContain('Latest read failed: still failing.');
    expect(html).not.toContain('Status read failed:');
    expect(html).toContain('<span>Process</span> down');
  });

  it('shows the failure note and no sections before the first success', () => {
    const html = renderDashboardView({ readError: 'missing project' }, 0);
    expect(html).toContain('Status read failed: missing project.');
    expect(html).toContain('No snapshot yet.');
    expect(html).not.toContain('<section');
    expect(html).not.toContain('seconds old');
  });
});
