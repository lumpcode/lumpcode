import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AgentCommandFn, createWorkflowRuntime, isProjectRoot, isWorkspacePath } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import { createLiveStepOutput } from './liveStepOutput';

/** An agent printing one NDJSON line `{"t":"<token>"}`, after `delaySeconds`. */
function ndjsonAgent(token: string, delaySeconds: number): AgentCommandFn {
  const commandFn: AgentCommandFn = () => ({
    executable: 'sh',
    args: ['-c', `sleep ${delaySeconds}; printf '%s\\n' '{"t":"${token}"}'`],
  });
  commandFn.commandName = 'json-agent';
  return commandFn;
}

const presenterModules = new Map<string, AgentCommandModule>([[
  'json-agent',
  { command: () => null, presentOutput: () => (input) => input.chunk.replace(/\{"t":"(\w+)"\}/g, 'shown $1') },
]]);

describe('createLiveStepOutput with parallel prompts', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'lumpcode-live-step-')));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('presents each call with its own presenter, under its own header', async () => {
    const written: string[] = [];
    const live = createLiveStepOutput({
      lumpName: 'myLump',
      write: (text) => {
        written.push(text);
      },
      logger: { warn: () => undefined },
    });
    live.setCommandModules(presenterModules);
    if (!isProjectRoot(dir) || !isWorkspacePath(dir)) throw new Error(`not a usable fixture path: ${dir}`);
    const runtime = createWorkflowRuntime({
      context: { name: 'ctx', variables: {} },
      lumpVariables: {},
      projectRoot: dir,
      workspacePath: dir,
      onCommandOutput: live.onCommandOutput,
    });

    const slow = await runtime.agent.session(ndjsonAgent('A', 0.6));
    const fast = await runtime.agent.session(ndjsonAgent('B', 0));
    await Promise.all([slow.prompt('A'), fast.prompt('B')]);
    await runtime.endScope();

    const text = written.join('');
    expect(text).not.toContain('{"t":');
    for (const token of ['A', 'B']) {
      const shownAt = text.indexOf(`shown ${token}`);
      expect(shownAt).toBeGreaterThan(0);
      const lastHeader = text.slice(0, shownAt).split('\n').filter((line) => line.startsWith('── ')).at(-1);
      expect(lastHeader).toMatch(new RegExp(`^── ctx · prompt · ${token} \\(json-agent, session `));
    }
  });
});
