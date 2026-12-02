/** Grok Build flags from `model` and `agentPermissions` (`sandbox`, `allowedTools`, `disallowedTools`). */
export function resolveGrokArgs({ agentPermissions = {}, model }) {
    const args = [];
    if (typeof model === 'string' && model.length > 0) {
        args.push('--model', model);
    }
    if (typeof agentPermissions.sandbox === 'string' && agentPermissions.sandbox.length > 0) {
        args.push('--sandbox', agentPermissions.sandbox);
    }
    for (const tool of toolList(agentPermissions.allowedTools)) {
        args.push('--allowedTools', tool);
    }
    for (const tool of toolList(agentPermissions.disallowedTools)) {
        args.push('--disallowedTools', tool);
    }
    return args;
}

function toolList(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((tool) => typeof tool === 'string' && tool.length > 0);
}
