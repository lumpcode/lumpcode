import { describe, expect, it } from 'vitest';

import type { OutputDetail } from '../../types/OutputDetail';
import type { PresentOutputFnFactory } from '../../types/PresentOutputFn';

import { presentOutput as presentAntigravity } from './antigravity.js';
import { presentOutput as presentClaude } from './claude-code.js';
import { presentOutput as presentCodex } from './codex.js';
import { presentOutput as presentCopilot } from './copilot.js';
import { presentOutput as presentGrok } from './grok.js';
import { presentOutput as presentOpenCode } from './opencode.js';

const factoryStart = {
    lumpVariables: {},
    options: {},
    contextName: 'ctx',
    executable: 'agent',
};

function feed(factory: PresentOutputFnFactory, chunks: string[], outputDetail: OutputDetail) {
    const present = factory(factoryStart);
    return chunks.map((chunk) => present({ stream: 'stdout', chunk, outputDetail }) ?? '').join('');
}

describe('preset presentOutput', () => {
    it('claude-code: loud includes a tool line, quiet keeps mixed assistant text', () => {
        const chunks = [
            '{"type":"assistant","message":{"content":[{"type":"text","text":"I\'ll read it."},{"type":"tool_use","name":"Read","input":{"file_path":"src/Button.tsx"}}]}}\n',
        ];
        const loud = feed(presentClaude, chunks, 'loud');
        const quiet = feed(presentClaude, chunks, 'quiet');
        expect(loud).toBe("I'll read it.\ntool Read src/Button.tsx\n");
        expect(quiet).toBe("I'll read it.\n");
        expect(loud).not.toContain('{"type"');
        expect(quiet).not.toContain('{"type"');
    });

    it('copilot: loud includes a tool line, quiet does not', () => {
        const chunks = [
            '{"type":"assistant.message","data":{"content":"Hello"}}\n',
            '{"type":"tool.execution_start","data":{"toolName":"bash","arguments":{"command":"npm test"}}}\n',
        ];
        const loud = feed(presentCopilot, chunks, 'loud');
        const quiet = feed(presentCopilot, chunks, 'quiet');
        expect(loud).toBe('Hello\ntool bash npm test\n');
        expect(quiet).toBe('Hello\n');
        expect(loud).not.toContain('{"type"');
        expect(quiet).not.toContain('{"type"');
    });

    it('codex: loud includes a tool line, quiet does not', () => {
        const chunks = [
            '{"type":"item.completed","item":{"type":"agent_message","text":"Done."}}\n',
            '{"type":"item.started","item":{"type":"command_execution","command":"npm test"}}\n',
            '{"type":"item.completed","item":{"type":"file_change","path":"src/Button.tsx"}}\n',
            '{"type":"item.started","item":{"type":"mcp_tool_call","tool":"search","server":"docs"}}\n',
        ];
        const loud = feed(presentCodex, chunks, 'loud');
        const quiet = feed(presentCodex, chunks, 'quiet');
        expect(loud).toBe('Done.\ntool command_execution npm test\ntool file_change src/Button.tsx\ntool search docs\n');
        expect(quiet).toBe('Done.\n');
        expect(loud).not.toContain('{"type"');
        expect(quiet).not.toContain('{"type"');
    });

    it('opencode: loud includes a tool line, quiet does not', () => {
        const chunks = [
            '{"type":"text","part":{"text":"Updating the button."}}\n',
            '{"type":"tool_use","part":{"tool":"bash","state":{"input":{"command":"npm test"}}}}\n',
        ];
        const loud = feed(presentOpenCode, chunks, 'loud');
        const quiet = feed(presentOpenCode, chunks, 'quiet');
        expect(loud).toBe('Updating the button.\ntool bash npm test\n');
        expect(quiet).toBe('Updating the button.\n');
        expect(loud).not.toContain('{"type"');
        expect(quiet).not.toContain('{"type"');
    });

    it('drops a result frame and writes a non-json line', () => {
        const present = presentClaude(factoryStart);
        expect(present({
            stream: 'stdout',
            chunk: '{"type":"result","result":"done"}\n',
            outputDetail: 'loud',
        })).toBeUndefined();
        expect(present({
            stream: 'stderr',
            chunk: 'warning: slow\n',
            outputDetail: 'loud',
        })).toBe('warning: slow\n');
    });

    it('grok presents a line split across chunks once', () => {
        const present = presentGrok(factoryStart);
        const first = present({ stream: 'stdout', chunk: '{"type":"text","data":"Up', outputDetail: 'loud' });
        const second = present({ stream: 'stdout', chunk: 'dating."}\n{"type":"end"}\n', outputDetail: 'loud' });
        expect(first).toBeUndefined();
        expect(second).toBe('Updating.\n');
    });

    // Real Grok Build 2.0.21 streaming-json events.
    const grokChunks = [
        '{"type":"available_commands","commands":[{"name":"compact"}]}\n',
        '{"type":"thought","data":"Let me look at the button."}\n',
        '{"type":"text","data":"I\'ll read"}\n',
        '{"type":"text","data":" the button."}\n',
        '{"type":"tool_call","toolCallId":"t1","toolName":"read_file","title":"Read src/Button.tsx","rawInput":{"target_file":"src/Button.tsx"}}\n',
        '{"type":"tool_call_update","toolCallId":"t1","status":"completed"}\n',
        '{"type":"tool_call","toolCallId":"t2","toolName":"write","title":"Write src/Button.tsx","rawInput":{"file_path":"src/Button.tsx","content":"x"}}\n',
        '{"type":"text","data":"Done."}\n',
        '{"type":"usage","inputTokens":120,"outputTokens":30}\n',
        '{"type":"end"}\n',
    ];

    it('grok: loud concatenates text chunks and shows tool lines, ignoring thoughts and bookkeeping', () => {
        const loud = feed(presentGrok, grokChunks, 'loud');
        expect(loud).toBe("I'll read the button.\ntool read_file src/Button.tsx\ntool write src/Button.tsx\nDone.\n");
        expect(loud).not.toContain('{"type"');
        expect(loud).not.toContain('Let me look');
    });

    it('grok: quiet closes the text line at a tool call without a tool line', () => {
        const quiet = feed(presentGrok, grokChunks, 'quiet');
        expect(quiet).toBe("I'll read the button.\nDone.\n");
        expect(quiet).not.toContain('{"type"');
    });

    it('grok: targets a tool by its command or pattern, else its title', () => {
        const chunks = [
            '{"type":"tool_call","toolName":"run_terminal_cmd","title":"Run","rawInput":{"command":"npm test"}}\n',
            '{"type":"tool_call","toolName":"grep","title":"Grep","rawInput":{"pattern":"Button","path":"src"}}\n',
            '{"type":"tool_call","title":"Search the web","rawInput":{}}\n',
            '{"type":"tool_call","toolName":"todo","title":"Update todos"}\n',
        ];
        expect(feed(presentGrok, chunks, 'loud')).toBe(
            'tool run_terminal_cmd npm test\ntool grep src\ntool Search the web\ntool todo Update todos\n',
        );
    });

    it('grok: an error prints its message and end closes an open text line once', () => {
        const chunks = [
            '{"type":"text","data":"Working"}\n',
            '{"type":"error","message":"Rate limited"}\n',
            '{"type":"text","data":"again"}\n',
            '{"type":"end"}\n',
            '{"type":"end"}\n',
        ];
        expect(feed(presentGrok, chunks, 'loud')).toBe('Working\nRate limited\nagain\n');
        expect(feed(presentGrok, chunks, 'quiet')).toBe('Working\nRate limited\nagain\n');
    });

    it('grok: each command call gets a fresh presenter', () => {
        expect(feed(presentGrok, ['{"type":"text","data":"Open"}\n'], 'loud')).toBe('Open');
        expect(feed(presentGrok, ['{"type":"end"}\n'], 'loud')).toBe('');
    });

    it('antigravity: streams text_delta, shows active tools once in loud mode, drops init/result/done tools', () => {
        const chunks = [
            '{"event":"init","conversation_id":"cid-1","init":{"cwd":"/project"}}\n',
            '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"src/Button.tsx"}}}}\n',
            '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"src/Button.tsx"},"output":"ok"}}}\n',
            '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"npm test"}}}}\n',
            '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"Updated "}}\n',
            '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"the button.\\n"}}\n',
            '{"event":"result","result":{"conversation_id":"cid-1","status":"SUCCESS","response":"Updated the button.\\n"}}\n',
        ];
        const loud = feed(presentAntigravity, chunks, 'loud');
        const quiet = feed(presentAntigravity, chunks, 'quiet');
        expect(loud).toBe('tool read_file src/Button.tsx\ntool run_command npm test\nUpdated the button.\n');
        expect(quiet).toBe('Updated the button.\n');
        expect(loud).not.toContain('{"event"');
        expect(quiet).not.toContain('{"event"');
    });
});
