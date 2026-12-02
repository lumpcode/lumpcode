import { presentCursorEvent } from './presentCursorLine.js';
import { toolLine } from './presentNdjson.js';

// Grok Build documents `--output-format streaming-json` as newline-delimited events
// without a schema. It runs Cursor's agent harness, so Cursor's event shapes come first;
// the fallbacks cover common text and tool event shapes so a transcript is never empty.

function textOf(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value
            .filter((block) => block && block.type !== 'thinking' && typeof block.text === 'string')
            .map((block) => block.text)
            .join('');
    }
    return '';
}

function fallbackText(event) {
    if (event.type === 'thinking' || event.type === 'reasoning') return '';
    if (event.role !== undefined && event.role !== 'assistant') return '';
    return textOf(event.text) || textOf(event.content) || textOf(event.delta?.text) || textOf(event.message?.content);
}

function fallbackTool(event) {
    if (!/tool/.test(String(event.type ?? ''))) return null;
    if (event.subtype !== undefined && event.subtype !== 'started') return null;
    const name = event.name ?? event.tool ?? event.tool_name;
    if (typeof name !== 'string') return null;
    const input = event.input ?? event.args ?? event.arguments ?? {};
    const target = input.path || input.file_path || input.filePath || input.command || input.cmd || '';
    return { name, target };
}

export function presentGrokEvent(event, outputDetail) {
    if (!event || typeof event !== 'object') return '';
    const cursorShaped = presentCursorEvent(event, outputDetail);
    if (cursorShaped) return cursorShaped;
    if (event.type === 'assistant' || event.type === 'tool_call') return '';

    const tool = fallbackTool(event);
    if (tool) return outputDetail === 'quiet' ? '' : toolLine(tool.name, tool.target);

    if (event.type === 'result' || event.type === 'system' || event.type === 'user') return '';
    const text = fallbackText(event);
    return text ? `${text}\n` : '';
}
