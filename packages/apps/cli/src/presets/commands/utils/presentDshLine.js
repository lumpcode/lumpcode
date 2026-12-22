import { toolLine } from './presentNdjson.js';

// `dsh headless --json` (0.2.2-rc.5) writes one event per line. `text` carries committed assistant
// text and `tool_call` a `tool` name and its `input`. `final` repeats the committed text and the
// presenter's text fallback already shows the `dsh:` stderr line of an `error`, so both are skipped
// along with `session`, `status`, `thinking` and `tool_result`.

const TARGET_KEYS = ['file_path', 'path', 'filePath', 'command', 'cmd', 'pattern', 'url'];

function toolTarget(input) {
    if (!input || typeof input !== 'object') return '';
    for (const key of TARGET_KEYS) {
        const value = input[key];
        if (typeof value === 'string' && value.length > 0) return value;
    }
    return '';
}

export function presentDshEvent(event, outputDetail) {
    if (!event || typeof event !== 'object') return '';
    switch (event.type) {
        case 'text': {
            if (typeof event.text !== 'string' || !event.text) return '';
            return event.text.endsWith('\n') ? event.text : `${event.text}\n`;
        }
        case 'tool_call': {
            if (outputDetail === 'quiet') return '';
            const name = typeof event.tool === 'string' ? event.tool : '';
            return toolLine(name, toolTarget(event.input));
        }
        default:
            return '';
    }
}
