import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export type FakePr = {
  number: number;
  url: string;
  head: string;
  base: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  title: string;
  body: string;
};

/** A raw GitHub review comment as `gh api repos/{owner}/{repo}/pulls/<n>/comments` returns it. */
export type FakeGhComment = {
  id: number;
  body: string;
  commit_id?: string | null;
  original_commit_id?: string | null;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  user: { login: string };
  created_at: string;
  html_url: string;
};

/** Makes the next `times` calls whose args contain every `includes` entry exit non-zero. */
export type FakeGhFailure = { includes: string[]; stderr: string; exitCode?: number; times: number };

export type FakeGhState = {
  nextNumber: number;
  prs: FakePr[];
  /** Comment pages per PR number; `gh api --paginate` returns every page, without it only the first. */
  comments: Record<string, FakeGhComment[][]>;
  failures: FakeGhFailure[];
  /** Printed as-is instead of JSON for calls whose args contain every entry. */
  rawStdout: Array<{ includes: string[]; stdout: string }>;
};

export type FakeGhCall = { args: string[]; cwd: string };

export type FakeGh = {
  dir: string;
  readState(): Promise<FakeGhState>;
  updateState(update: (state: FakeGhState) => void): Promise<void>;
  calls(): Promise<FakeGhCall[]>;
  /** Restores `PATH` and removes the shim folder. */
  cleanup(): Promise<void>;
};

const REPO_URL = 'https://github.com/org/repo';

/**
 * A `gh` shim on `PATH` (in `os.tmpdir()`) simulating `pr list`, `pr create`, `pr view` and
 * `api .../pulls/<n>/comments` against a JSON state file, logging every call with its cwd.
 */
export async function installFakeGh(initial: Partial<FakeGhState> = {}): Promise<FakeGh> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-fake-gh-'));
  const statePath = path.join(dir, 'state.json');
  const callsPath = path.join(dir, 'calls.jsonl');
  const state: FakeGhState = { nextNumber: 1, prs: [], comments: {}, failures: [], rawStdout: [], ...initial };
  await fs.writeFile(statePath, JSON.stringify(state));
  await fs.writeFile(callsPath, '');
  await fs.mkdir(path.join(dir, 'bin'));
  const shimPath = path.join(dir, 'bin', 'gh');
  await fs.writeFile(shimPath, shimSource({ statePath, callsPath }), { mode: 0o755 });

  const previousPath = process.env.PATH;
  process.env.PATH = `${path.join(dir, 'bin')}${path.delimiter}${previousPath ?? ''}`;

  const readState = async () => JSON.parse(await fs.readFile(statePath, 'utf8')) as FakeGhState;
  return {
    dir,
    readState,
    async updateState(update) {
      const current = await readState();
      update(current);
      await fs.writeFile(statePath, JSON.stringify(current));
    },
    async calls() {
      const lines = (await fs.readFile(callsPath, 'utf8')).split('\n').filter((line) => line.length > 0);
      return lines.map((line) => JSON.parse(line) as FakeGhCall);
    },
    async cleanup() {
      process.env.PATH = previousPath;
      // A poll still in flight may write the state or call log while the folder goes away.
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

/** The value after `flag` in `args`, or undefined. */
export function flagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

export function ghComment(overrides: Partial<FakeGhComment> & { id: number }): FakeGhComment {
  return {
    body: `comment ${overrides.id}`,
    commit_id: 'sha-default',
    original_commit_id: 'sha-default',
    path: 'src/a.ts',
    line: 3,
    user: { login: 'reviewer' },
    created_at: '2026-12-01T10:00:00Z',
    html_url: `${REPO_URL}/pull/1#discussion_r${overrides.id}`,
    ...overrides,
  };
}

function shimSource(paths: { statePath: string; callsPath: string }): string {
  return `#!${process.execPath}
const fs = require('node:fs');
const STATE = ${JSON.stringify(paths.statePath)};
const CALLS = ${JSON.stringify(paths.callsPath)};
const REPO_URL = ${JSON.stringify(REPO_URL)};
const args = process.argv.slice(2);
fs.appendFileSync(CALLS, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const save = () => fs.writeFileSync(STATE, JSON.stringify(state));
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const has = (list) => list.every((entry) => args.includes(entry));
const fail = (stderr, code = 1) => { process.stderr.write(stderr + '\\n'); process.exit(code); };
const pick = (pr, fields) => Object.fromEntries(fields.map((f) => [f, pr[f]]));

const failure = state.failures.find((f) => f.times > 0 && has(f.includes));
if (failure) { failure.times -= 1; save(); fail(failure.stderr, failure.exitCode ?? 1); }
const raw = state.rawStdout.find((r) => has(r.includes));
if (raw) { process.stdout.write(raw.stdout); process.exit(0); }

const fields = (flag('--json') || 'number,url').split(',');
if (args[0] === 'pr' && args[1] === 'list') {
  const head = flag('--head'); const base = flag('--base'); const wanted = flag('--state') || 'open';
  const prs = state.prs.filter((pr) => (!head || pr.head === head) && (!base || pr.base === base)
    && (wanted === 'all' || pr.state === wanted));
  process.stdout.write(JSON.stringify(prs.map((pr) => pick(pr, fields))) + '\\n');
} else if (args[0] === 'pr' && args[1] === 'create') {
  const head = flag('--head'); const base = flag('--base');
  if (state.prs.some((pr) => pr.head === head && pr.base === base && pr.state === 'open')) {
    fail('a pull request for branch "' + head + '" into branch "' + base + '" already exists');
  }
  const number = state.nextNumber++;
  const pr = { number, url: REPO_URL + '/pull/' + number, head, base, state: 'open',
    draft: args.includes('--draft'), title: flag('--title'), body: flag('--body') };
  state.prs.push(pr); save();
  process.stdout.write(pr.url + '\\n');
} else if (args[0] === 'pr' && args[1] === 'view') {
  const target = args[2];
  const pr = [...state.prs].reverse().find((p) => String(p.number) === target || p.head === target || p.url === target);
  if (!pr) fail('no pull requests found for branch "' + target + '"');
  process.stdout.write(JSON.stringify(pick(pr, fields)) + '\\n');
} else if (args[0] === 'api') {
  const endpoint = args.find((a) => /pulls\\/[^/]+\\/comments/.test(a));
  const match = endpoint && endpoint.match(/pulls\\/([^/]+)\\/comments/);
  if (!match) fail('fake gh: unsupported api call ' + args.join(' '));
  const pages = state.comments[match[1]] || [[]];
  const served = args.includes('--paginate') ? pages : pages.slice(0, 1);
  process.stdout.write(args.includes('--slurp') ? JSON.stringify(served) : served.map((p) => JSON.stringify(p)).join(''));
} else {
  fail('fake gh: unsupported command ' + args.join(' '));
}
`;
}
