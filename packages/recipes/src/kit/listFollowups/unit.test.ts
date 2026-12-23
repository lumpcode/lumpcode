import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** `ListedFollowup` as `lumpcode followup-list --json` emits it in `data`. */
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

type ListFollowupsInput = { projectRoot: string; lumpName?: string; contextName?: string; lumpcodeBin?: string };
type ListFollowups = (input: ListFollowupsInput) => Promise<ListedFollowup[]>;

// followup-commands: replace with a static `import { listFollowups } from './main'` in the impl stage.
async function loadListFollowups(): Promise<ListFollowups> {
  const modulePath = './main';
  return ((await import(/* @vite-ignore */ modulePath)) as { listFollowups: ListFollowups }).listFollowups;
}

const FOLLOWUP: ListedFollowup = {
  id: 'le-coord0001',
  lumpName: 'coordinator',
  discoveryBranch: 'feature/umbrella',
  baseBranch: 'feature/umbrella',
  workBranch: 'lump/coordinator/umbrella',
  pushed: false,
  contexts: [{ name: 'umbrella', pushed: false }],
  hostLive: true,
  dormant: false,
  closing: false,
  startedAt: '2026-12-20T10:00:00.000Z',
  workspacePath: '/project/.lumpcode/worktrees/lump/coordinator/umbrella',
};

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix.skip('listFollowups', () => {
  let dir: string;
  let projectRoot: string;
  let bin: string;
  let callFile: string;
  let listFollowups: ListFollowups;

  beforeEach(async () => {
    listFollowups = await loadListFollowups();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'list-followups-'));
    projectRoot = path.join(dir, 'project');
    await fs.mkdir(projectRoot);
    bin = path.join(dir, 'fake-lumpcode');
    callFile = path.join(dir, 'call.json');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /**
   * A fake `lumpcode` that records its argv and cwd, then writes `stdout` / `stderr` the way
   * `addCommand` + `cliLog` do (`console.log` / `console.error` of one JSON line) and exits.
   */
  async function writeFakeBin(output: { stdout?: string; stderr?: string; exitCode: number }): Promise<void> {
    await fs.writeFile(bin, `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(callFile)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
${output.stdout !== undefined ? `console.log(${JSON.stringify(output.stdout)});` : ''}
${output.stderr !== undefined ? `console.error(${JSON.stringify(output.stderr)});` : ''}
process.exit(${output.exitCode});
`);
    await fs.chmod(bin, 0o755);
  }

  async function readCall(): Promise<{ args: string[]; cwd: string }> {
    return JSON.parse(await fs.readFile(callFile, 'utf8')) as { args: string[]; cwd: string };
  }

  /** Exactly what `cliLog({ messages, data }, true)` prints for a successful `followup-list --json`. */
  const cliJsonStdout = (data: ListedFollowup[]) => JSON.stringify({ messages: data.length === 0 ? ['No followups.'] : ['ID  LUMP ...'], data });

  it('runs `<bin> followup-list --json` in projectRoot and returns data from the { messages, data } envelope', async () => {
    await writeFakeBin({ stdout: cliJsonStdout([FOLLOWUP]), exitCode: 0 });

    const listed = await listFollowups({ projectRoot, lumpcodeBin: bin });

    expect(listed).toEqual([FOLLOWUP]);
    const call = await readCall();
    expect(call.args).toEqual(['followup-list', '--json']);
    expect(await fs.realpath(call.cwd)).toBe(await fs.realpath(projectRoot));
  });

  it('an empty list returns []', async () => {
    await writeFakeBin({ stdout: cliJsonStdout([]), exitCode: 0 });
    expect(await listFollowups({ projectRoot, lumpcodeBin: bin })).toEqual([]);
  });

  it('forwards lumpName as --lump and contextName as --context', async () => {
    await writeFakeBin({ stdout: cliJsonStdout([FOLLOWUP]), exitCode: 0 });

    await listFollowups({ projectRoot, lumpcodeBin: bin, lumpName: 'coordinator', contextName: 'umbrella' });

    const { args } = await readCall();
    expect(args.slice(0, 2)).toEqual(['followup-list', '--json']);
    expect(args.slice(2).join(' ')).toContain('--lump coordinator');
    expect(args.slice(2).join(' ')).toContain('--context umbrella');
    expect(args).toHaveLength(6);
  });

  it('defaults the binary to `lumpcode` found on PATH', async () => {
    await writeFakeBin({ stdout: cliJsonStdout([FOLLOWUP]), exitCode: 0 });
    await fs.rename(bin, path.join(dir, 'lumpcode'));
    const previousPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${previousPath ?? ''}`;
    try {
      expect(await listFollowups({ projectRoot })).toEqual([FOLLOWUP]);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it('a non-zero exit throws with the CLI messages written to stderr as { messages }', async () => {
    await writeFakeBin({ stderr: JSON.stringify({ messages: ['Not a lumpcode project root.'] }), exitCode: 1 });

    await expect(listFollowups({ projectRoot, lumpcodeBin: bin })).rejects.toThrow(/Not a lumpcode project root\./);
  });

  it('stdout that is not JSON throws', async () => {
    await writeFakeBin({ stdout: 'No followups.', exitCode: 0 });
    await expect(listFollowups({ projectRoot, lumpcodeBin: bin })).rejects.toThrow(Error);
  });

  it('a JSON envelope without a data array throws', async () => {
    await writeFakeBin({ stdout: JSON.stringify({ messages: ['No followups.'] }), exitCode: 0 });
    await expect(listFollowups({ projectRoot, lumpcodeBin: bin })).rejects.toThrow(Error);
  });

  it('a missing binary throws', async () => {
    await expect(listFollowups({ projectRoot, lumpcodeBin: path.join(dir, 'does-not-exist') })).rejects.toThrow(Error);
  });

  it('is exported from the kit and the package root (re-exported by `lumpcode`)', async () => {
    const kit = (await import('../index')) as unknown as Record<string, unknown>;
    const root = (await import('../../index')) as unknown as Record<string, unknown>;
    expect(typeof kit.listFollowups).toBe('function');
    expect(root.listFollowups).toBe(kit.listFollowups);
  });
});
