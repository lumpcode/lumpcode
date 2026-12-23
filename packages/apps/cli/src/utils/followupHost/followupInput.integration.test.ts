import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createFollowupHostProject, type FollowupHostProject } from '../../testing/followupHostProject';
import { deadOwnerForTest } from '../../testing/followupRecordFixtures';
import { pollUntil } from '../pollUntil';
import { openSessionRegistry } from '../sessionRegistry';
import { requestFollowupClose, runFollowupHost } from '.';

const ID = 'le-api00001';
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/**
 * followup-api through the real host: `followup` receives the full `FollowupInput`
 * (`createFollowupInput` wired into `runFollowupHost`). followup-api: unskip in the impl stage.
 */
describePosix('runFollowupHost: FollowupInput (followup-api)', () => {
  let p: FollowupHostProject;

  beforeEach(async () => {
    p = await createFollowupHostProject({ prefix: 'followup-api-host-', localJson: { maxDiscoveryWorktrees: 1 } });
  });

  afterEach(async () => {
    await p.cleanup();
  });

  function startHost() {
    const signals = new EventEmitter();
    const outcome = runFollowupHost({
      ...p.worker,
      followupId: ID,
      projectRoot: p.projectRoot,
      logger: createSpyLogger(),
      signals: signals as unknown as Pick<NodeJS.Process, 'on' | 'off'>,
      closePollIntervalMs: 200,
    });
    return { signals, outcome };
  }

  const waitForMarker = (name: string) => pollUntil({
    timeoutMs: 60_000,
    intervalMs: 50,
    timeoutError: `the followup never wrote ${name}`,
    poll: async () => ((await p.hasMarker(name)) ? true : undefined),
  });

  const readMarker = (name: string) => fs.readFile(p.marker(name), 'utf8');
  const transcriptPath = () => path.join(p.projectRoot, '.lumpcode', 'lumps', 'fl', 'transcripts', 'main', `${ID}.log`);

  it('hands the record fields: branch undefined when nothing was pushed, contexts, lumpVariables, both paths', async () => {
    await p.writeLumpWithFollowup(`  async followup({ branch, contexts, lumpVariables, projectRoot, workspacePath }) {
    const fs = await import('node:fs');
    fs.writeFileSync(${JSON.stringify(p.marker('input.json'))}, JSON.stringify({
      branch: branch === undefined ? 'none' : branch.name,
      contexts: contexts.map((entry) => ({ name: entry.context.name, pushed: entry.pushed, result: entry.result })),
      lumpVariables,
      projectRoot,
      workspacePath,
    }));
  },`);
    await p.writeRecord(ID, { lumpVariables: { reviewer: 'bot' } });
    const host = startHost();
    await waitForMarker('input.json');

    expect(JSON.parse(await readMarker('input.json'))).toEqual({
      branch: 'none',
      contexts: [{ name: 'a', pushed: false, result: { message: 'did a' } }],
      lumpVariables: { reviewer: 'bot' },
      projectRoot: p.projectRoot,
      workspacePath: p.workspacePath,
    });
    host.signals.emit('SIGTERM');
    expect(await host.outcome).toBe('stopped');
  }, 90_000);

  it('close() inside lock(): the section drains, new lock() entries are refused, then onClose runs and the followup is cleaned up', async () => {
    const order = p.marker('order.log');
    await p.writeLumpWithFollowup(`  async followup({ lock, close, onClose, workspacePath }) {
    const fs = await import('node:fs');
    const log = (line) => fs.appendFileSync(${JSON.stringify(order)}, line + '\\n');
    onClose(({ reason }) => log('onClose:' + reason + ':workspace=' + fs.existsSync(workspacePath)));
    let closeResolved;
    // Registered here, outside the section: a top-level entry once close() resolved.
    void new Promise((resolve) => (closeResolved = resolve)).then(() => {
      lock(async () => log('late entry ran')).catch((error) => log('refused: ' + error.message));
    });
    setTimeout(() => {
      void lock(async () => {
        await close();
        log('close resolved');
        closeResolved();
        await new Promise((resolve) => setTimeout(resolve, 400));
        log('section end');
      });
    }, 0);
  },`);
    await p.writeRecord(ID);
    const host = startHost();

    expect(await host.outcome).toBe('closed');
    expect((await readMarker('order.log')).trim().split('\n')).toEqual([
      'close resolved',
      'refused: Followup is closed',
      'section end',
      'onClose:closed:workspace=true',
    ]);
    expect(await p.readRecord(ID)).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(false);
  }, 90_000);

  it('a followup closing itself on its first line leaves no record and no workspace', async () => {
    await p.writeLumpWithFollowup(`  async followup({ close }) {
    await close();
  },`);
    await p.writeRecord(ID);
    expect(await startHost().outcome).toBe('closed');
    expect(await p.readRecord(ID)).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(false);
  }, 90_000);

  it('once and state survive a relaunch', async () => {
    await p.writeLumpWithFollowup(`  async followup({ once, state }) {
    const fs = await import('node:fs');
    const runs = (await state.get('runs')) ?? 0;
    await state.set('runs', runs + 1);
    const first = await once(() => ({ launchedAt: Date.now() }), 'first');
    fs.writeFileSync(${JSON.stringify(p.marker('run'))} + (runs + 1), JSON.stringify(first));
  },`);
    await p.writeRecord(ID);
    const first = startHost();
    await waitForMarker('run1');
    first.signals.emit('SIGTERM');
    expect(await first.outcome).toBe('stopped');

    const second = startHost();
    await waitForMarker('run2');
    second.signals.emit('SIGTERM');
    expect(await second.outcome).toBe('stopped');

    expect(await readMarker('run2')).toBe(await readMarker('run1'));
    expect(await p.readRecord(ID)).toMatchObject({ state: { runs: 2 }, once: { first: JSON.parse(await readMarker('run1')) } });
  }, 120_000);

  describe('transcript', () => {
    it('appends a start line, log and shell output to the run transcript <id>.log, on every launch', async () => {
      await fs.mkdir(path.dirname(transcriptPath()), { recursive: true });
      await fs.writeFile(transcriptPath(), 'workflow output\n');
      await p.writeLumpWithFollowup(`  async followup({ log, shell }) {
    const fs = await import('node:fs');
    log('followup says hi');
    await shell('echo shell-out-marker');
    fs.writeFileSync(${JSON.stringify(p.marker('done'))}, 'done');
  },`);
      await p.writeRecord(ID);
      const first = startHost();
      await waitForMarker('done');
      first.signals.emit('SIGTERM');
      expect(await first.outcome).toBe('stopped');
      await fs.rm(p.marker('done'));
      const second = startHost();
      await waitForMarker('done');
      second.signals.emit('SIGTERM');
      expect(await second.outcome).toBe('stopped');

      const text = await fs.readFile(transcriptPath(), 'utf8');
      expect(text.startsWith('workflow output\n')).toBe(true);
      expect(text.split(`--- followup started (pid ${process.pid}) ---\n`)).toHaveLength(3);
      expect(text).toContain('followup says hi');
      expect(text).toContain('shell-out-marker');
    }, 120_000);

    it('writes no transcript with writeTranscripts: false', async () => {
      await p.writeLumpWithFollowup(`  writeTranscripts: false,
  async followup({ log }) {
    const fs = await import('node:fs');
    log('followup says hi');
    fs.writeFileSync(${JSON.stringify(p.marker('done'))}, 'done');
  },`);
      await p.writeRecord(ID);
      const host = startHost();
      await waitForMarker('done');
      host.signals.emit('SIGTERM');
      expect(await host.outcome).toBe('stopped');
      expect(existsSync(transcriptPath())).toBe(false);
    }, 90_000);
  });

  describe('sessions', () => {
    /** A `.lumpcode/commands/fake.ts` module that logs prompts and deletions to the files folder. */
    async function writeFakeCommand(): Promise<void> {
      const dir = path.join(p.projectRoot, '.lumpcode', 'commands');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'fake.ts'), `import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
export function command({ prompt, sessionId }) {
  fs.appendFileSync(${JSON.stringify(p.marker('prompts.log'))}, JSON.stringify({ prompt, sessionId }) + '\\n');
  return { executable: 'true', args: [] };
}
export async function createSession() {
  return 'new-' + randomUUID();
}
export async function sessionExists() {
  return true;
}
export async function deleteSession({ sessionId }) {
  fs.appendFileSync(${JSON.stringify(p.marker('deleted.log'))}, sessionId + '\\n');
}
`);
    }

    async function seedContextSession(): Promise<void> {
      await openSessionRegistry({ ...p.worker, logger: createSpyLogger() }).put({
        sessionId: 'workflow-impl-session' as never,
        lump: 'fl',
        context: 'a',
        name: 'impl',
        command: 'fake',
        loadable: true,
        cwd: p.workspacePath,
        baseBranch: 'main',
        discoveryBranch: 'main',
        lifespan: 'context',
        owner: deadOwnerForTest(),
        lastUsedAt: new Date().toISOString(),
      });
    }

    it("resumes the workflow's context session by name; ephemeral sessions live across callbacks and end on close, after onClose", async () => {
      await writeFakeCommand();
      await p.writeLumpWithFollowup(`  agent: { command: 'fake' },
  async followup({ contexts, onClose }) {
    const fs = await import('node:fs');
    const [target] = contexts;
    const impl = await target.agent.session({ name: 'impl' });
    await impl.prompt('address the review');
    const scratch = await target.agent.session();
    await scratch.prompt('first');
    fs.writeFileSync(${JSON.stringify(p.marker('sessions.json'))}, JSON.stringify({ impl: impl.sessionId, resumed: impl.resumed, scratch: scratch.sessionId }));
    onClose(() => {
      const deleted = fs.existsSync(${JSON.stringify(p.marker('deleted.log'))}) ? fs.readFileSync(${JSON.stringify(p.marker('deleted.log'))}, 'utf8') : '';
      fs.writeFileSync(${JSON.stringify(p.marker('deleted-at-onclose'))}, deleted);
    });
    setTimeout(() => {
      void scratch.prompt('second').then(() => fs.writeFileSync(${JSON.stringify(p.marker('second'))}, 'ok'));
    }, 100);
  },`);
      await p.writeRecord(ID);
      await seedContextSession();
      const host = startHost();
      await waitForMarker('second');

      const sessions = JSON.parse(await readMarker('sessions.json')) as { impl: string; resumed: boolean; scratch: string };
      expect(sessions).toMatchObject({ impl: 'workflow-impl-session', resumed: true });
      const prompts = (await readMarker('prompts.log')).trim().split('\n').map((line) => JSON.parse(line) as { prompt: string; sessionId: string });
      expect(prompts).toEqual([
        { prompt: 'address the review', sessionId: 'workflow-impl-session' },
        { prompt: 'first', sessionId: sessions.scratch },
        { prompt: 'second', sessionId: sessions.scratch },
      ]);
      expect(await p.hasMarker('deleted.log')).toBe(false);

      await requestFollowupClose({ ...p.worker, id: ID, reason: 'closed' });
      expect(await host.outcome).toBe('closed');
      expect(await readMarker('deleted-at-onclose')).not.toContain(sessions.scratch);
      expect((await readMarker('deleted.log')).split('\n')).toContain(sessions.scratch);
    }, 120_000);
  });
});
