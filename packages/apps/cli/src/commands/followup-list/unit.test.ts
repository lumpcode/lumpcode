import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger, createWorkerCommandTestProject } from '../../testing';
import { deadOwnerForTest, followupRecordForTest } from '../../testing/followupRecordFixtures';
import type { Command as CliCommand } from '../../types';
import type { CommandInputSchema } from '../../types/CommandInputSchema';
import { removeTempTestDirs } from '../../utils';
import { addCommand } from '../../utils/addCommand';
import { type FollowupRecord, openFollowupRegistry } from '../../utils/followupRegistry';
import { readOwnStartId } from '../../utils/processStartId';

/** The `--json` row `followup-list` emits, as the requirements pin it. */
type ListedFollowup = {
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  workBranch: string;
  pushed: boolean;
  branch?: string;
  contexts: Array<{ name: string; pushed: boolean }>;
  hostLive: boolean;
  dormant: boolean;
  closing: boolean;
  startedAt: string;
  workspacePath: string;
};

type Injections = { projectRoot: string; localConfigFolderPath: string; globalConfigFolderPath: string };

// followup-commands: replace with a static `import { command } from './main'` in the impl stage.
async function loadCommand(): Promise<CliCommand> {
  const modulePath = './main';
  return ((await import(/* @vite-ignore */ modulePath)) as { command: CliCommand }).command;
}

const minutesAfter = (base: string, minutes: number) => new Date(Date.parse(base) + minutes * 60_000).toISOString();
const T0 = '2026-12-20T10:00:00.000Z';

describe.skip('followup-list command', () => {
  let projectRoot: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;
  let liveOwner: { pid: number; startId: string };
  let command: CliCommand;
  const projectName = 'followup-list-project';

  beforeEach(async () => {
    ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-followup-list-', projectName }));
    liveOwner = { pid: process.pid, startId: await readOwnStartId() };
    command = await loadCommand();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
  });

  function record(input: {
    id: string;
    lumpName?: string;
    pushed?: boolean;
    contextNames?: string[];
    overrides?: Record<string, unknown>;
  }): FollowupRecord {
    const lumpName = input.lumpName ?? 'alpha';
    return followupRecordForTest({
      id: input.id,
      lumpName,
      workBranch: `lump/${lumpName}/${input.id}`,
      workspacePath: `/workspaces/${input.id}`,
      pushed: input.pushed ?? true,
      contextNames: input.contextNames ?? ['a'],
      overrides: { startedAt: T0, ...input.overrides },
    }) as unknown as FollowupRecord;
  }

  async function put(...records: FollowupRecord[]) {
    const registry = openFollowupRegistry({ globalConfigFolderPath, projectName, logger: createSpyLogger() });
    for (const r of records) await registry.create(r);
  }

  async function list(options: Record<string, unknown> = {}) {
    const injections: Injections = { projectRoot, localConfigFolderPath, globalConfigFolderPath };
    const result = await command.handlerMaker(injections)({ options, arguments: {} });
    if (!result.success) throw new Error(result.data.messages.join('\n'));
    return result.data as { messages: string[]; data: ListedFollowup[] };
  }

  it('is registered in commands/index.ts as followupList, named followup-list', async () => {
    const commands = (await import('../index')) as unknown as Record<string, { name?: string } | undefined>;
    expect(commands.followupList?.name).toBe('followup-list');
    expect(command.name).toBe('followup-list');
  });

  it('an empty registry prints "No followups." and an empty array', async () => {
    const result = await list({ json: true });
    expect(result.messages).toEqual(['No followups.']);
    expect(result.data).toEqual([]);
  });

  it('prints the table sorted by startedAt then id: live, dead, dormant and closing hosts, — for an unpushed branch', async () => {
    await put(
      record({ id: 'le-closing1', overrides: { owner: liveOwner, startedAt: minutesAfter(T0, 3), closeRequest: { reason: 'closed', requestedAt: T0 } } }),
      record({ id: 'le-dormant1', overrides: { startedAt: minutesAfter(T0, 2), dormant: { since: T0, discoverySha: 'abc' } } }),
      record({ id: 'le-live0002', lumpName: 'coord', pushed: false, contextNames: ['umbrella', 'other'], overrides: { owner: liveOwner } }),
      record({ id: 'le-live0001', overrides: { owner: liveOwner } }),
      record({ id: 'le-dead0001', overrides: { owner: deadOwnerForTest(), startedAt: minutesAfter(T0, 1) } }),
    );

    const { messages } = await list();

    expect(messages[0]).toMatch(/^ID\s+LUMP\s+CONTEXTS\s+BRANCH\s+HOST\s+STARTED$/);
    const rows = messages.slice(1).map((line) => line.split(/\s{2,}/));
    expect(rows.map((row) => row[0])).toEqual(['le-live0001', 'le-live0002', 'le-dead0001', 'le-dormant1', 'le-closing1']);
    expect(rows[0]!.slice(0, 5)).toEqual(['le-live0001', 'alpha', 'a', 'lump/alpha/le-live0001', 'live']);
    expect(rows[1]!.slice(0, 5)).toEqual(['le-live0002', 'coord', 'umbrella,other', '—', 'live']);
    expect(rows[2]![4]).toBe('dead');
    expect(rows[3]![4]).toBe('dormant');
    // closeRequest wins over a live host.
    expect(rows[4]![4]).toBe('closing');
    for (const row of rows) expect(row[5]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // Columns line up: every row starts its HOST cell where the header does.
    const at = messages[0]!.indexOf('HOST');
    for (const line of messages.slice(1)) expect(line.slice(at)).toMatch(/^(live|dead|dormant|closing)\s/);
  });

  it('a dead host with no dormant field is dead, and a dormant record with a live owner is live', async () => {
    await put(
      record({ id: 'le-a', overrides: { owner: undefined } }),
      record({ id: 'le-b', overrides: { owner: liveOwner, dormant: { since: T0 } } }),
    );
    const { data } = await list({ json: true });
    expect(data.map((f) => [f.id, f.hostLive, f.dormant])).toEqual([['le-a', false, false], ['le-b', true, true]]);
    const { messages } = await list();
    expect(messages.slice(1).map((line) => line.split(/\s{2,}/)[4])).toEqual(['dead', 'live']);
  });

  it('--lump keeps that lump\'s followups and --context keeps those with a context of that name', async () => {
    await put(
      record({ id: 'le-1', contextNames: ['a', 'b'] }),
      record({ id: 'le-2', contextNames: ['c'], overrides: { startedAt: minutesAfter(T0, 1) } }),
      record({ id: 'le-3', lumpName: 'beta', contextNames: ['b'], overrides: { startedAt: minutesAfter(T0, 2) } }),
    );
    expect((await list({ lump: 'alpha' })).data.map((f) => f.id)).toEqual(['le-1', 'le-2']);
    expect((await list({ context: 'b' })).data.map((f) => f.id)).toEqual(['le-1', 'le-3']);
    expect((await list({ lump: 'alpha', context: 'b' })).data.map((f) => f.id)).toEqual(['le-1']);
    expect((await list({ lump: 'gamma' })).messages).toEqual(['No followups.']);
  });

  it('--json gives each ListedFollowup: branch only when pushed, contexts as name and pushed, never the raw record fields', async () => {
    await put(
      record({ id: 'le-pushed', overrides: { owner: deadOwnerForTest(), dormant: { since: T0 } } }),
      record({ id: 'le-local', lumpName: 'coord', pushed: false, contextNames: ['umbrella'], overrides: { owner: liveOwner, startedAt: minutesAfter(T0, 1), closeRequest: { reason: 'closed', requestedAt: T0 } } }),
    );

    const { data } = await list({ json: true });

    expect(data).toEqual([
      {
        id: 'le-pushed',
        lumpName: 'alpha',
        discoveryBranch: 'main',
        baseBranch: 'main',
        workBranch: 'lump/alpha/le-pushed',
        pushed: true,
        branch: 'lump/alpha/le-pushed',
        contexts: [{ name: 'a', pushed: true }],
        hostLive: false,
        dormant: true,
        closing: false,
        startedAt: T0,
        workspacePath: '/workspaces/le-pushed',
      },
      {
        id: 'le-local',
        lumpName: 'coord',
        discoveryBranch: 'main',
        baseBranch: 'main',
        workBranch: 'lump/coord/le-local',
        pushed: false,
        contexts: [{ name: 'umbrella', pushed: false }],
        hostLive: true,
        dormant: false,
        closing: true,
        startedAt: minutesAfter(T0, 1),
        workspacePath: '/workspaces/le-local',
      },
    ]);
    expect(data[1]).not.toHaveProperty('branch');
  });

  it('never changes a record (no host spawned, no owner or backoff written)', async () => {
    const dead = record({ id: 'le-dead', overrides: { owner: deadOwnerForTest() } });
    await put(dead);
    await list({ json: true });
    const registry = openFollowupRegistry({ globalConfigFolderPath, projectName });
    expect(await registry.read('le-dead')).toEqual(dead);
  });

  it('through addCommand, --json writes exactly { messages, data } on stdout (no success field): the envelope listFollowups parses', async () => {
    await put(record({ id: 'le-1' }));
    const stdout: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void stdout.push(String(line)));
    const exit = vi.fn((code: number) => {
      throw new Error(`exit ${code}`);
    }) as unknown as (code: number) => never;
    const program = new Command();
    const injections: Injections = { projectRoot, localConfigFolderPath, globalConfigFolderPath };
    await addCommand(command.inputSchema as unknown as CommandInputSchema, command.handlerMaker(injections), command.name, command.description, { exit })(program);

    await program.parseAsync(['followup-list', '--json', '--lump', 'alpha', '--context', 'a'], { from: 'user' });

    expect(exit).not.toHaveBeenCalled();
    expect(stdout).toHaveLength(1);
    const parsed = JSON.parse(stdout[0]!) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['data', 'messages']);
    expect((parsed.data as ListedFollowup[]).map((f) => f.id)).toEqual(['le-1']);
  });

  it('fails outside a lumpcode project', async () => {
    const result = await command.handlerMaker({ projectRoot: globalConfigFolderPath, localConfigFolderPath: `${globalConfigFolderPath}/.lumpcode`, globalConfigFolderPath })({ options: {}, arguments: {} });
    expect(result.success).toBe(false);
  });
});
