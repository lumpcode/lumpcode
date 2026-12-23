import { runGh } from '../openPr/github';
import type { PrReviewComment } from './main';

type GithubReviewComment = {
  id: number;
  body?: string;
  commit_id?: string | null;
  original_commit_id?: string | null;
  path?: string | null;
  line?: number | null;
  original_line?: number | null;
  user?: { login?: string } | null;
  created_at?: string;
  html_url?: string;
};

/** Every review comment on the PR that carries a commit sha, across all `--paginate` pages. */
export async function listGithubReviewComments(input: { cwd: string; prId: string }): Promise<PrReviewComment[]> {
  const stdout = await runGh({
    args: ['api', '--paginate', `repos/{owner}/{repo}/pulls/${input.prId}/comments`],
    cwd: input.cwd,
  });
  return parseConcatenatedJson(stdout)
    .flatMap((page) => (Array.isArray(page) ? (page as GithubReviewComment[]) : []))
    .flatMap((raw) => {
      const commitSha = raw.commit_id || raw.original_commit_id;
      if (!commitSha) return [];
      const line = raw.line ?? raw.original_line;
      return [{
        id: String(raw.id),
        body: raw.body ?? '',
        commitSha,
        ...(raw.path ? { path: raw.path } : {}),
        ...(typeof line === 'number' ? { line } : {}),
        author: raw.user?.login ?? '',
        createdAt: raw.created_at ?? '',
        url: raw.html_url ?? '',
      }];
    });
}

/** Parses `gh api --paginate` output: one JSON value per page, printed back to back. */
export function parseConcatenatedJson(text: string): unknown[] {
  const values: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '[' || char === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) values.push(JSON.parse(text.slice(start, i + 1)));
    } else if (depth === 0 && char !== undefined && char.trim() !== '') {
      throw new Error(`gh api printed invalid JSON: ${text.slice(0, 200)}`);
    }
  }
  if (depth !== 0 || inString) throw new Error(`gh api printed truncated JSON: ${text.slice(0, 200)}`);
  return values;
}
