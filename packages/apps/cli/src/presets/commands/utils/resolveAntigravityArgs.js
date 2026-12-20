const DEFAULT_DENY_RULES = ['command(git commit)', 'command(git push)'];

function stringList(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => typeof item === 'string' && item.length > 0);
}

/** Antigravity CLI (`agy`) flags from `model` and `agentPermissions`. */
export function resolveAntigravityArgs({ agentPermissions = {}, model } = {}) {
    const args = [];

    if (typeof agentPermissions.mode === 'string' && agentPermissions.mode.length > 0) {
        args.push('--mode', agentPermissions.mode);
    }

    if (typeof model === 'string' && model.length > 0) {
        args.push('--model', model);
    }

    if (agentPermissions.sandbox === true) {
        args.push('--sandbox');
    }

    if (agentPermissions.dangerouslySkipPermissions !== false) {
        args.push('--dangerously-skip-permissions');
    }

    if (typeof agentPermissions.agent === 'string' && agentPermissions.agent.length > 0) {
        args.push('--agent', agentPermissions.agent);
    }

    if (agentPermissions.disableSlashCommands === true) {
        args.push('--disable-slash-commands');
    }

    for (const dir of stringList(agentPermissions.addDirs)) {
        args.push('--add-dir', dir);
    }

    const allow = [...new Set(stringList(agentPermissions.allow))];
    const deny = [...new Set([...DEFAULT_DENY_RULES, ...stringList(agentPermissions.deny)])];
    const ask = [...new Set(stringList(agentPermissions.ask))];
    const permissions = {
        ...(allow.length > 0 ? { allow } : {}),
        deny,
        ...(ask.length > 0 ? { ask } : {}),
    };
    args.push('--settings', JSON.stringify({ permissions }));

    return args;
}
