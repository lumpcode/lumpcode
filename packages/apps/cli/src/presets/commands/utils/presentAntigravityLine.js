import { toolLine } from './presentNdjson.js';

function targetFrom(params) {
    if (!params || typeof params !== 'object') return '';
    return params.Path
        || params.TargetFile
        || params.AbsolutePath
        || params.CommandLine
        || params.DirectoryPath
        || params.SearchPath
        || params.SearchDirectory
        || params.Query
        || params.Url
        || params.file_path
        || params.path
        || params.filePath
        || params.command
        || '';
}

export function presentAntigravityEvent(event, outputDetail) {
    if (!event || typeof event !== 'object') return '';
    if (event.event !== 'step_update') return '';
    const step = event.step_update;
    if (!step || typeof step !== 'object') return '';

    if (step.step_type === 'agent_response') {
        const delta = step.text_delta;
        if (typeof delta !== 'string' || delta.length === 0) return '';
        if (step.state === 'DONE' && !delta.endsWith('\n')) return `${delta}\n`;
        return delta;
    }

    if (outputDetail === 'quiet') return '';

    if (step.step_type === 'tool' && step.state === 'ACTIVE') {
        const name = step.tool_name || step.tool_info?.name || 'tool';
        return toolLine(name, targetFrom(step.tool_info?.parameters));
    }

    if (step.state === 'ACTIVE' && Array.isArray(step.subagent_info?.subagents)) {
        let out = '';
        for (const subagent of step.subagent_info.subagents) {
            if (!subagent || typeof subagent !== 'object') continue;
            out += toolLine(subagent.type_name || 'subagent', subagent.role || '');
        }
        return out;
    }

    return '';
}
