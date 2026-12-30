import type { ExtractAnswerFn } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { extractAnswer as antigravity } from './antigravity.js';
import { extractAnswer as claudeCode } from './claude-code.js';
import { extractAnswer as codex } from './codex.js';
import { extractAnswer as copilot } from './copilot.js';
import { extractAnswer as deepseekHarness } from './deepseek-harness.js';
import { extractAnswer as grok } from './grok.js';
import { extractAnswer as opencode } from './opencode.js';

function ndjson(...events: unknown[]): string {
  return events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event))).join('\n') + '\n';
}

const STDERR = 'warning: rate limit close\n';

type PresetCase = {
  extract: ExtractAnswerFn;
  /** Narration and tools, then a closing answer `Final answer.` */
  multiTool: string;
  /** Narration, then a tool call, then exit with no closing text. */
  toolEnding: string;
  /** Tool events only. */
  toolOnly: string;
};

const claudeTool = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: 'src/a.ts' } });
const claudeResult = (id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'file' }] } });
const codexTool = (type: string) => ({ type: 'item.completed', item: { type, command: 'npm test', path: 'src/a.ts' } });
const agStep = (index: number, step: Record<string, unknown>) => ({ event: 'step_update', step_update: { step_index: index, ...step } });
const agText = (index: number, delta: string, state = 'ACTIVE') => agStep(index, { step_type: 'agent_response', state, text_delta: delta });
const agTool = (index: number) => agStep(index, { step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file' });
const copilotTool = { type: 'tool.execution_start', data: { toolName: 'bash', arguments: { command: 'npm test' } } };
const dshTool = { type: 'tool_call', tool: 'read', input: { path: 'src/a.ts' } };
const opencodeTool = { type: 'tool_use', part: { tool: 'bash', state: { input: { command: 'npm test' } } } };

const PRESETS: Record<string, PresetCase> = {
  'claude-code': {
    extract: claudeCode,
    multiTool: ndjson(
      { type: 'system', subtype: 'init', session_id: 's1' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Let me look.' }, claudeTool('t1')] } },
      claudeResult('t1'),
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'One more.' }, claudeTool('t2')] } },
      claudeResult('t2'),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Final answer.' }] } },
      { type: 'result', subtype: 'success', result: 'Final answer.' },
    ),
    toolEnding: ndjson(
      { type: 'assistant', message: { content: [{ type: 'text', text: "I'll edit it." }, claudeTool('t1')] } },
      claudeResult('t1'),
    ),
    toolOnly: ndjson({ type: 'assistant', message: { content: [claudeTool('t1')] } }, claudeResult('t1')),
  },
  'codex': {
    extract: codex,
    multiTool: ndjson(
      { type: 'thread.started', thread_id: 'th1' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'Checking.' } },
      { type: 'item.started', item: { type: 'command_execution', command: 'npm test' } },
      codexTool('command_execution'),
      { type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } },
      codexTool('mcp_tool_call'),
      { type: 'item.completed', item: { type: 'agent_message', text: 'Final answer.' } },
      { type: 'turn.completed', usage: {} },
    ),
    toolEnding: ndjson({ type: 'item.completed', item: { type: 'agent_message', text: "I'll run tests." } }, codexTool('command_execution')),
    toolOnly: ndjson(codexTool('command_execution'), codexTool('file_change')),
  },
  'antigravity': {
    extract: antigravity,
    multiTool: ndjson(
      agText(0, 'Let me '),
      agText(0, 'look.', 'DONE'),
      agTool(1),
      agText(2, 'Final '),
      agText(2, 'answer.', 'DONE'),
      { event: 'result', result: { response: 'Final answer.' } },
    ),
    toolEnding: ndjson(agText(0, 'I will look.', 'DONE'), agTool(1)),
    toolOnly: ndjson(agTool(0), agTool(1)),
  },
  'grok': {
    extract: grok,
    multiTool: ndjson(
      { type: 'text', data: 'Let me ' },
      { type: 'thought', data: 'hmm' },
      { type: 'tool_call', toolName: 'read_file', rawInput: { path: 'src/a.ts' } },
      { type: 'tool_call_update' },
      'not json noise',
      { type: 'text', data: 'Final ' },
      { type: 'text', data: 'answer.' },
      { type: 'end' },
    ),
    toolEnding: ndjson({ type: 'text', data: "I'll read it." }, { type: 'tool_call', toolName: 'read_file' }, { type: 'end' }),
    toolOnly: ndjson({ type: 'tool_call', toolName: 'read_file' }, { type: 'end' }),
  },
  'copilot': {
    extract: copilot,
    multiTool: ndjson(
      { type: 'assistant.message_delta', data: { delta: 'Let me ' } },
      { type: 'assistant.message', data: { content: 'Let me check.' } },
      copilotTool,
      { type: 'tool.execution_complete', data: { toolName: 'bash' } },
      { type: 'assistant.message_delta', data: { delta: 'Final ' } },
      { type: 'assistant.message_delta', data: { delta: 'answer.' } },
      { type: 'assistant.message', data: { content: 'Final answer.' } },
    ),
    toolEnding: ndjson({ type: 'assistant.message', data: { content: 'Let me check.' } }, copilotTool),
    toolOnly: ndjson(copilotTool, { type: 'tool.execution_complete', data: {} }),
  },
  'deepseek-harness': {
    extract: deepseekHarness,
    multiTool: ndjson(
      { type: 'session', id: 'd1' },
      { type: 'thinking', text: 'hmm' },
      { type: 'text', text: 'Looking.' },
      dshTool,
      { type: 'tool_result', output: 'file' },
      { type: 'text', text: 'Final answer.' },
      { type: 'final', text: 'Final answer.' },
    ),
    toolEnding: ndjson({ type: 'text', text: 'Looking.' }, dshTool, { type: 'tool_result', output: 'file' }),
    toolOnly: ndjson(dshTool, { type: 'tool_result', output: 'file' }),
  },
  'opencode': {
    extract: opencode,
    multiTool: ndjson(
      { type: 'step_start' },
      { type: 'text', part: { text: 'Updating.' } },
      opencodeTool,
      { type: 'text', part: { text: 'Final ' } },
      { type: 'text', part: { text: 'answer.' } },
      { type: 'step_finish' },
    ),
    toolEnding: ndjson({ type: 'text', part: { text: 'Updating.' } }, opencodeTool, { type: 'step_finish' }),
    toolOnly: ndjson(opencodeTool, { type: 'step_finish' }),
  },
};

const cases = Object.entries(PRESETS);

describe.skip('preset extractAnswer', () => {
  describe.each(cases)('%s', (_name, preset) => {
    it('returns only the closing answer of a multi-tool turn, without narration, events or stderr', () => {
      expect(preset.extract({ stdout: preset.multiTool, stderr: STDERR })).toBe('Final answer.');
    });

    it("returns '' for a turn that ends on a tool call after narration, and for a tool-only turn", () => {
      expect(preset.extract({ stdout: preset.toolEnding, stderr: '' })).toBe('');
      expect(preset.extract({ stdout: preset.toolOnly, stderr: '' })).toBe('');
    });

    it('returns undefined for plain non-JSON output so the raw output is kept', () => {
      expect(preset.extract({ stdout: 'All done, no events here.\n', stderr: '' })).toBeUndefined();
    });

    it('keeps no state between calls', () => {
      const first = preset.extract({ stdout: preset.multiTool, stderr: '' });
      preset.extract({ stdout: preset.toolEnding, stderr: '' });
      expect(preset.extract({ stdout: preset.multiTool, stderr: '' })).toBe(first);
    });
  });

  it('claude-code: the result event wins; without one, the last assistant text after its tool_use, string content included', () => {
    const resultWins = ndjson(
      { type: 'assistant', message: { content: [{ type: 'text', text: 'From message.' }] } },
      { type: 'result', subtype: 'success', result: 'From result.' },
    );
    const afterTool = ndjson({ type: 'assistant', message: { content: [{ type: 'text', text: 'Before.' }, claudeTool('t1'), { type: 'text', text: 'After.' }] } });
    const stringContent = ndjson(
      { type: 'assistant', message: { content: [claudeTool('t1')] } },
      claudeResult('t1'),
      { type: 'assistant', message: { content: 'Plain string answer.' } },
    );

    expect(claudeCode({ stdout: resultWins, stderr: '' })).toBe('From result.');
    expect(claudeCode({ stdout: afterTool, stderr: '' })).toBe('After.');
    expect(claudeCode({ stdout: stringContent, stderr: '' })).toBe('Plain string answer.');
  });

  it('antigravity: result.response wins; without one, the deltas of the last agent_response step only', () => {
    const resultWins = ndjson(agText(0, 'From steps.', 'DONE'), { event: 'result', result: { response: 'From result.' } });
    const lastStep = ndjson(agText(0, 'Earlier step.', 'DONE'), agTool(1), agText(2, 'Aside.', 'DONE'), agText(3, 'Last '), agText(3, 'step.', 'DONE'));

    expect(antigravity({ stdout: resultWins, stderr: '' })).toBe('From result.');
    expect(antigravity({ stdout: lastStep, stderr: '' })).toBe('Last step.');
  });

  it('copilot: joins the deltas after the last tool when no assistant.message follows them', () => {
    const deltasOnly = ndjson(
      { type: 'assistant.message', data: { content: 'Before.' } },
      copilotTool,
      { type: 'assistant.message_delta', data: { delta: 'Streamed ' } },
      { type: 'assistant.message_delta', data: { delta: 'answer.' } },
    );

    expect(copilot({ stdout: deltasOnly, stderr: '' })).toBe('Streamed answer.');
  });

  it('deepseek-harness: the final event wins; without one, the last text after the last tool_call', () => {
    const finalWins = ndjson({ type: 'text', text: 'From text.' }, { type: 'final', text: 'From final.' });
    const noFinal = ndjson({ type: 'text', text: 'Before.' }, dshTool, { type: 'text', text: 'First.' }, { type: 'text', text: 'Last.' });

    expect(deepseekHarness({ stdout: finalWins, stderr: '' })).toBe('From final.');
    expect(deepseekHarness({ stdout: noFinal, stderr: '' })).toBe('Last.');
  });

  it('keeps the answer text as emitted, without trimming', () => {
    const padded = ndjson({ type: 'text', part: { text: '\n  Indented answer.\n' } });

    expect(opencode({ stdout: padded, stderr: '' })).toBe('\n  Indented answer.\n');
  });
});
