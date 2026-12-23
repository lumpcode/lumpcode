import { execBinary } from '@lumpcode/core';

type GithubPr = { number: number; url: string };

/** Runs `gh` in `cwd` and returns stdout, throwing with stderr on a non-zero exit. */
export async function runGh(input: { args: string[]; cwd: string }): Promise<string> {
  const result = await execBinary({ binaryPath: 'gh', args: input.args, cwd: input.cwd });
  if (!result.success) {
    const stderr = result.data.stderr?.trim();
    throw new Error(`gh ${input.args.slice(0, 2).join(' ')} failed: ${stderr || result.data.message}`);
  }
  return result.data.stdout;
}

function parseJson(stdout: string, what: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`gh ${what} printed invalid JSON: ${stdout.slice(0, 200)}`);
  }
}

function toGithubPr(value: unknown, what: string): GithubPr {
  const pr = value as Partial<GithubPr> | null;
  if (typeof pr?.number !== 'number' || typeof pr.url !== 'string') {
    throw new Error(`gh ${what} returned no PR number and url`);
  }
  return { number: pr.number, url: pr.url };
}

/** Returns the open PR for (head, base), or creates one. Throws on any `gh` failure. */
export async function openGithubPrOnce(input: {
  cwd: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}): Promise<{ id: string; url: string; created: boolean }> {
  const { cwd, head, base, title, body, draft } = input;
  const listed = parseJson(
    await runGh({ args: ['pr', 'list', '--head', head, '--base', base, '--state', 'open', '--json', 'number,url'], cwd }),
    'pr list',
  );
  if (!Array.isArray(listed)) {
    throw new Error('gh pr list did not return an array');
  }
  if (listed.length > 0) {
    const existing = toGithubPr(listed[0], 'pr list');
    return { id: String(existing.number), url: existing.url, created: false };
  }

  const createdStdout = await runGh({
    args: ['pr', 'create', ...(draft ? ['--draft'] : []), '--base', base, '--head', head, '--title', title, '--body', body],
    cwd,
  });
  const url = createdStdout.trim().split('\n').pop()?.trim() ?? '';
  const number = /\/pull\/(\d+)\/?$/.exec(url)?.[1];
  if (!number) {
    // A retry finds the PR through `gh pr list`, so throwing keeps `once()` resumable.
    throw new Error(`gh pr create printed no PR url: ${createdStdout.slice(0, 200)}`);
  }
  return { id: number, url, created: true };
}
