import { execBinary } from '@lumpcode/core';

/** One followup as `lumpcode followup-list --json` emits it. */
export type ListedFollowup = {
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  workBranch: string;
  pushed: boolean;
  /** Present only when `pushed` is true. */
  branch?: string;
  contexts: Array<{ name: string; pushed: boolean }>;
  hostLive: boolean;
  dormant: boolean;
  closing: boolean;
  startedAt: string;
  workspacePath: string;
};

export type ListFollowupsInput = {
  projectRoot: string;
  lumpName?: string;
  contextName?: string;
  /** Override CLI binary path/name (default `'lumpcode'`). */
  lumpcodeBin?: string;
};

function cliMessages(output: string): string | undefined {
  try {
    const parsed = JSON.parse(output) as { messages?: unknown };
    return Array.isArray(parsed.messages) ? parsed.messages.join('\n') : undefined;
  } catch {
    return undefined;
  }
}

/** The project's registered followups, read through `lumpcode followup-list --json` (never the worker files directly). */
export async function listFollowups(input: ListFollowupsInput): Promise<ListedFollowup[]> {
  const args = ['followup-list', '--json'];
  if (input.lumpName !== undefined) args.push('--lump', input.lumpName);
  if (input.contextName !== undefined) args.push('--context', input.contextName);
  const result = await execBinary({ binaryPath: input.lumpcodeBin ?? 'lumpcode', args, cwd: input.projectRoot });
  if (!result.success) {
    const stderr = result.data.stderr?.trim() ?? '';
    throw new Error(`lumpcode followup-list failed: ${cliMessages(stderr) ?? (stderr || result.data.message)}`);
  }
  let parsed: { data?: unknown };
  try {
    parsed = JSON.parse(result.data.stdout) as { data?: unknown };
  } catch {
    throw new Error(`lumpcode followup-list printed invalid JSON: ${result.data.stdout.trim()}`);
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray(parsed.data)) {
    throw new Error('lumpcode followup-list --json printed no data array');
  }
  return parsed.data as ListedFollowup[];
}
