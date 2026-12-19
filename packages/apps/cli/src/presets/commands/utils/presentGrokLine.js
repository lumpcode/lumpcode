import { toolLine } from './presentNdjson.js';

// Grok Build 2.0.21 `--output-format streaming-json` emits one event per line:
// `text` and `thought` carry a token chunk in `data`, `tool_call` carries `toolName`,
// `title` and `rawInput`, `end` closes the turn and `error` carries a `message`.
// `usage`, `available_commands` and `tool_call_update` add nothing to a transcript.

const TARGET_KEYS = [
    'file_path',
    'target_file',
    'path',
    'target_directory',
    'directory',
    'command',
    'cmd',
    'pattern',
    'url',
];

function toolTarget(event) {
    const input = event.rawInput && typeof event.rawInput === 'object' ? event.rawInput : {};
    for (const key of TARGET_KEYS) {
        const value = input[key];
        if (typeof value === 'string' && value) return value;
    }
    return typeof event.title === 'string' ? event.title : '';
}

/**
 * A presenter for one command call. Text arrives as token chunks, so it is written raw and
 * the open line is closed with a newline before a tool line and at the end of the turn.
 */
export function createGrokEventPresenter() {
    let textLineOpen = false;

    function closeTextLine() {
        if (!textLineOpen) return '';
        textLineOpen = false;
        return '\n';
    }

    return (event, outputDetail) => {
        if (!event || typeof event !== 'object') return '';
        switch (event.type) {
            case 'text': {
                if (typeof event.data !== 'string' || !event.data) return '';
                textLineOpen = !event.data.endsWith('\n');
                return event.data;
            }
            case 'tool_call': {
                const closed = closeTextLine();
                if (outputDetail === 'quiet') return closed;
                const name = event.toolName || event.title || '';
                const target = toolTarget(event);
                return closed + toolLine(name, target === name ? '' : target);
            }
            case 'end':
                return closeTextLine();
            case 'error': {
                const message = typeof event.message === 'string' ? event.message : '';
                if (!message) return '';
                return `${closeTextLine()}${message}\n`;
            }
            default:
                return '';
        }
    };
}
