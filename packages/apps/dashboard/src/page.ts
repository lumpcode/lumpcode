import { dashboardNotices, SNAPSHOT_STALE_AFTER_MS, STATUS_POLL_INTERVAL_MS } from './snapshotTiming';
import { lumpfishFaviconHref, lumpfishSvg, PAGE_CSS } from './stylesAndBrand';
import type { DashboardStatus, DashboardView } from './types';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STATE_LABEL: Record<DashboardStatus['state'], string> = {
  running: 'running',
  draining: 'draining: waiting for active runs to finish',
  stopped: 'stopped',
  shouldRunButDoesNot: 'not running, but it should: run lumpcode start',
};

const shortSha = (sha: string | undefined) => (sha ? sha.slice(0, 12) : 'unknown sha');

function list(items: string[], empty: string): string {
  return items.length > 0 ? `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>` : `<p>${escapeHtml(empty)}</p>`;
}

function section(title: string, body: string): string {
  return `<section class="card"><h2>${escapeHtml(title)}</h2>${body}</section>`;
}

function renderWorkerHealth(status: DashboardStatus): string {
  const { supervisor, orchestrator } = status.processes;
  const version = supervisor.cliVersion ?? orchestrator.cliVersion;
  const versionBit = version ? `, CLI ${escapeHtml(version)}` : '';
  let text: string;
  if (supervisor.up && orchestrator.up) {
    text = `up (pid ${supervisor.pid ?? '?'}${versionBit})`;
  } else if (supervisor.up) {
    text = `up (pid ${supervisor.pid ?? '?'}${versionBit}), restarting scheduler`;
  } else if (orchestrator.up) {
    text = `degraded (pid ${orchestrator.pid ?? '?'}${versionBit})`;
  } else {
    text = 'down';
  }
  return section('Worker', `<p><span>Process</span> ${text}</p>`);
}

type DashboardGitProbe = NonNullable<NonNullable<DashboardStatus['health']>['git']>['read'];

function failedDetail(error: string | undefined, lastOkAt: string | undefined): string {
  return `: ${escapeHtml(error ?? 'unknown error')}, ${lastOkAt ? `last ok ${escapeHtml(lastOkAt)}` : 'never ok'}`;
}

function probeItem(name: string, probe: DashboardGitProbe): string {
  if (!probe) return `${name} not checked`;
  const failed = probe.status === 'error' ? failedDetail(probe.error, probe.lastOkAt) : '';
  return `${name} ${escapeHtml(probe.status)} at ${escapeHtml(probe.checkedAt)}${failed}`;
}

function renderHealth(status: DashboardStatus): string {
  const git = status.health?.git;
  const items = [git ? `<span>Git</span> ${escapeHtml(git.status)}: ${probeItem('read', git.read)}; ${probeItem('write', git.write)}` : '<span>Git</span> not checked yet'];
  for (const agent of status.health?.agents ?? []) {
    const text = agent.detail ?? agent.message;
    const detail = agent.status === 'error' ? failedDetail(text, agent.lastOkAt) : text ? `: ${escapeHtml(text)}` : '';
    items.push(`<span>Agent ${escapeHtml(agent.command)}</span> ${escapeHtml(agent.status)} at ${escapeHtml(agent.checkedAt)}${detail}`);
  }
  return section('Health', list(items, ''));
}

function renderCapacity(status: DashboardStatus): string {
  const { capacity } = status;
  const run = capacity.runLumpExecutions > 0 ? ` ${capacity.runLumpExecutions} lumpcode run apart (not counted).` : '';
  return section('Capacity', `<p>${capacity.running} / ${capacity.maxParallelRun} worker runs active, ${capacity.queued} queued.${run}</p>`);
}

function renderGroups(status: DashboardStatus): string {
  const items = status.groups.map((group) => {
    const where = group.implicit ? `on ${escapeHtml(group.discoveryBranch)}, implicit` : `on ${escapeHtml(group.discoveryBranch)}`;
    const bits = [
      `<span>${escapeHtml(group.id)}</span> ${where}, ${escapeHtml(`${group.cron.expression} ${group.cron.timezone}`)}: ${escapeHtml(group.state)}`,
    ];
    if (group.nextFireAt) bits.push(`next fire ${escapeHtml(group.nextFireAt)}`);
    if (group.lastFiredAt) bits.push(`last fire ${escapeHtml(group.lastFiredAt)}`);
    if (group.error) bits.push(escapeHtml(group.error));
    return bits.join(', ');
  });
  const watched = status.watchedBranches.map((branch) => `<span>${escapeHtml(branch.branch)}</span> at ${escapeHtml(shortSha(branch.remoteSha))}`);
  return section('Groups', list(items, 'No group: only lumpcode run starts work.')) + section('Watched branches', list(watched, 'None read yet.'));
}

function renderDiscoveryWorktrees(status: DashboardStatus): string {
  const items = status.discoveryWorktreeSlots.map((slot) => {
    const where = slot.branch ? `${escapeHtml(slot.branch)} at ${escapeHtml(shortSha(slot.refreshedSha))}` : 'no branch yet';
    const error = slot.lastMoveError
      ? `; last move to ${escapeHtml(slot.lastMoveError.branch)} failed at ${escapeHtml(slot.lastMoveError.at)}: ${escapeHtml(slot.lastMoveError.error)}`
      : '';
    return `<span>Worktree ${slot.index}${slot.index === 0 ? ' (main)' : ''}</span> ${where}, ${slot.held ? 'held' : 'free'}${error}`;
  });
  return section('Discovery worktrees', list(items, 'None used yet.'));
}

function runItem(item: DashboardStatus['executionQueue']['running'][number]): string {
  const head = item.position !== undefined ? `${item.position}. ` : '';
  const origin = item.origin === 'run' ? ' (lumpcode run)' : item.groupId ? ` (group ${escapeHtml(item.groupId)})` : '';
  const since = item.startedAt ? `, since ${escapeHtml(item.startedAt)}` : '';
  const owner = item.pid === undefined
    ? ''
    : item.ownerAlive !== false && item.orphan
      ? ', its process died: the worker is cleaning it up'
      : `, pid ${item.pid}${item.ownerAlive === false ? ' gone' : ''}`;
  return `${head}<span>${escapeHtml(item.id)}</span> ${escapeHtml(item.lumpName)} (${escapeHtml(item.contextNames.join(', '))}) on ${escapeHtml(item.discoveryBranch)} → ${escapeHtml(item.branch)}${origin}${since}${owner}`;
}

function renderQueues(status: DashboardStatus): string {
  const waiting = [
    ...status.dueQueue.running.map((item) => `<span>${escapeHtml(item.id)}</span> ${escapeHtml(item.lumpName)} (group ${escapeHtml(item.groupId)}) being planned`),
    ...status.dueQueue.queued.map((item) => `${item.position ?? ''}. <span>${escapeHtml(item.id)}</span> ${escapeHtml(item.lumpName)} (group ${escapeHtml(item.groupId)}) due ${escapeHtml(item.dueAt)}`),
  ];
  const runs = [...status.executionQueue.running.map(runItem), ...status.executionQueue.queued.map(runItem)];
  return section('Waiting to plan', list(waiting, 'Empty.')) + section('Runs', list(runs, 'Empty.'));
}

function renderNotices(view: DashboardView, nowMs: number): string {
  const notices = dashboardNotices({
    nowMs,
    fetchedAt: view.fetchedAt,
    readError: view.readError,
  });
  const blocks: string[] = [];
  if (notices.showFailureNote && view.readError !== undefined) {
    const parts = [`Status read failed: ${view.readError}.`];
    if (view.fetchedAt !== undefined) {
      parts.push(`Last success: ${view.fetchedAt}.`);
    }
    blocks.push(`<p class="note" role="status">${escapeHtml(parts.join(' '))}</p>`);
  }
  if (notices.showStaleWarning) {
    const seconds = SNAPSHOT_STALE_AFTER_MS / 1000;
    const parts = [`This snapshot is at least ${seconds} seconds old.`];
    if (view.readError !== undefined) {
      parts.push(`Latest read failed: ${view.readError}.`);
    }
    blocks.push(`<p class="note" role="status">${escapeHtml(parts.join(' '))}</p>`);
  }
  return blocks.join('');
}

export function renderDashboardView(view: DashboardView, nowMs: number): string {
  const notices = renderNotices(view, nowMs);
  const status = view.status;
  if (status === undefined) {
    return `${notices}<p>No snapshot yet.</p>`;
  }
  const updated = view.fetchedAt !== undefined
    ? `<p class="meta">Last success: ${escapeHtml(view.fetchedAt)}</p>`
    : '';
  const notes = status.notes.map((note) => `<p class="note">${escapeHtml(note)}</p>`).join('');
  return `${notices}
      <h2 class="project">${escapeHtml(status.projectName)}</h2>
      <p class="lede">Worker: ${escapeHtml(STATE_LABEL[status.state])}. This page only watches.</p>
      ${notes}
      ${renderWorkerHealth(status)}
      ${renderHealth(status)}
      ${renderCapacity(status)}
      ${renderGroups(status)}
      ${renderDiscoveryWorktrees(status)}
      ${renderQueues(status)}
      ${updated}`;
}

function pollScript(): string {
  return `<script>
      const pollMs = ${STATUS_POLL_INTERVAL_MS};
      async function refresh() {
        try {
          const response = await fetch('/view', { cache: 'no-store' });
          if (!response.ok) return;
          const html = await response.text();
          const view = document.getElementById('view');
          if (view) view.innerHTML = html;
        } catch {
          return;
        }
      }
      async function loop() {
        for (;;) {
          await refresh();
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
      }
      loop();
    </script>`;
}

export function renderDashboardDocument(view: DashboardView, nowMs: number): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Lumpcode Worker Dashboard</title>
  <link rel="icon" type="image/svg+xml" href="${lumpfishFaviconHref()}">
  <style>${PAGE_CSS}</style>
</head>
<body>
  <main>
    <header class="masthead">
      ${lumpfishSvg({ embedTokens: false })}
      <h1>Lumpcode Worker Dashboard</h1>
    </header>
    <div id="view">${renderDashboardView(view, nowMs)}</div>
  </main>
  ${pollScript()}
</body>
</html>`;
}
