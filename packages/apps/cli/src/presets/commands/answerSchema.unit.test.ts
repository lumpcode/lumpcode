import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import type { AgentCommandFn, CommandDescriptor } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { command as antigravity } from './antigravity.js';
import { command as claudeCode, extractAnswer as claudeCodeAnswer } from './claude-code.js';
import { command as codex } from './codex.js';
import { command as copilot } from './copilot.js';
import { command as deepseekHarness } from './deepseek-harness.js';
import { command as grok } from './grok.js';
import { command as opencode } from './opencode.js';

const prompt = 'Triage this issue.';
const answerSchema = { type: 'object', properties: { verdict: { type: 'string', enum: ['keep', 'drop'] } }, required: ['verdict'] };

async function callWithSchema(command: AgentCommandFn): Promise<CommandDescriptor> {
  const descriptor = await command({
    prompt,
    sessionId: 'chat-1',
    answerSchema,
    options: {},
    context: { name: 'ctx', variables: {} },
    lumpVariables: {},
    workspacePath: '/workspace',
    projectRoot: '/project',
  } as Parameters<AgentCommandFn>[0]);
  if (!descriptor) throw new Error('expected a command descriptor');
  return descriptor;
}

describe.skip('preset answerSchema', () => {
  it.each([
    { name: 'claude-code', command: claudeCode },
    { name: 'antigravity', command: antigravity },
    { name: 'grok', command: grok },
  ])('$name passes the schema with its native --json-schema flag and leaves the prompt as is', async ({ command }) => {
    const { args } = await callWithSchema(command);

    const flagAt = args.indexOf('--json-schema');
    expect(flagAt).toBeGreaterThan(-1);
    expect(JSON.parse(args[flagAt + 1]!)).toEqual(answerSchema);
    expect(args).toContain(prompt);
  });

  it('codex writes the schema to a unique temp file passed before resume, and cleanup deletes it', async () => {
    const first = await callWithSchema(codex);
    const second = await callWithSchema(codex);
    const schemaPath = (descriptor: CommandDescriptor) => descriptor.args[descriptor.args.indexOf('--output-schema') + 1]!;

    expect(first.args.indexOf('--output-schema')).toBeGreaterThan(-1);
    expect(first.args.indexOf('--output-schema')).toBeLessThan(first.args.indexOf('resume'));
    expect(schemaPath(first).startsWith(tmpdir())).toBe(true);
    expect(schemaPath(first)).not.toBe(schemaPath(second));
    expect(JSON.parse(await readFile(schemaPath(first), 'utf8'))).toEqual(answerSchema);
    expect(first.args.at(-1)).toBe(prompt);

    await first.cleanup?.();
    await second.cleanup?.();
    expect(existsSync(schemaPath(first))).toBe(false);
    expect(existsSync(schemaPath(second))).toBe(false);
  });

  it.each([
    { name: 'copilot', command: copilot },
    { name: 'deepseek-harness', command: deepseekHarness },
    { name: 'opencode', command: opencode },
  ])('$name appends the schema instructions to the prompt, with no schema flag', async ({ command }) => {
    const { args } = await callWithSchema(command);

    const promptArg = args.find((arg) => arg.startsWith(prompt));
    expect(promptArg).toBeDefined();
    expect(promptArg).not.toBe(prompt);
    expect(promptArg).toContain(JSON.stringify(answerSchema));
    expect(args.some((arg) => arg.includes('schema') && arg.startsWith('--'))).toBe(false);
  });

  it('claude-code extractAnswer returns structured_output as JSON whenever the result carries it', () => {
    const stdout = (result: Record<string, unknown>) => [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Here you go.' }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', result: 'Here you go.', ...result }),
    ].join('\n') + '\n';

    expect(claudeCodeAnswer({ stdout: stdout({ structured_output: { verdict: 'keep' } }), stderr: '' })).toBe('{"verdict":"keep"}');
    expect(claudeCodeAnswer({ stdout: stdout({ structured_output: null }), stderr: '' })).toBe('null');
  });
});
