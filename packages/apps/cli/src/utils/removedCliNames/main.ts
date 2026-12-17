/** Where a removed per-daemon option sends the operator: groups choose the lumps and the schedule. */
export const GROUPS_DOCS_URL = 'https://www.lumpcode.com/docs/config/groups';

const COMMIT_A_GROUP = `commit a group (\`.lumpcode/groups/<id>.json\`) and push it: groups choose the lumps and the schedule. See ${GROUPS_DOCS_URL}`;

/** Commands removed in 0.12.0 and the one that replaces each. No aliases (decision 17). */
const REMOVED_COMMANDS: Record<string, string> = {
    'daemon-status': 'use `lumpcode worker-status`',
    'daemon-log': 'use `lumpcode worker-log`',
    'supervisor-log': 'use `lumpcode worker-log`',
    supervise: 'use `lumpcode start`',
};

/** Options removed in 0.12.0, per command, and what replaces each. */
export const REMOVED_CLI_OPTIONS: Record<string, Record<string, string>> = {
    start: {
        include: COMMIT_A_GROUP,
        exclude: COMMIT_A_GROUP,
        daemonId: COMMIT_A_GROUP,
        lumpName: COMMIT_A_GROUP,
        cronSetup: COMMIT_A_GROUP,
        superviseOnly: COMMIT_A_GROUP,
        foreground: 'run `lumpcode start`, then `lumpcode worker-log` (it follows the log)',
    },
    stop: {
        all: `${COMMIT_A_GROUP}. \`lumpcode stop\` stops the whole worker`,
        daemonId: `${COMMIT_A_GROUP}. \`lumpcode stop\` stops the whole worker`,
    },
    restart: {
        daemonId: `${COMMIT_A_GROUP}. \`lumpcode restart\` restarts the whole worker`,
    },
    transcript: {
        stamp: 'use `lumpcode transcript --execution <id>` (ids from `lumpcode transcript --list` and `lumpcode worker-status`)',
    },
};

function optionName(arg: string): string | undefined {
    if (!arg.startsWith('--')) return undefined;
    return arg.slice(2).split('=')[0];
}

/**
 * The message for a command or option removed in 0.12.0, naming its replacement, or `undefined`
 * when `argv` (the arguments after the binary and script) uses none. Checked before Commander
 * parses, so a removed name fails with its replacement instead of "unknown command".
 */
export function removedCliNameMessage(argv: readonly string[]): string | undefined {
    const commandName = argv.find((arg) => !arg.startsWith('-'));
    if (commandName === undefined) return undefined;
    const replacement = REMOVED_COMMANDS[commandName];
    if (replacement !== undefined) return `\`lumpcode ${commandName}\` was removed in 0.12.0: ${replacement}.`;

    const removed = REMOVED_CLI_OPTIONS[commandName];
    if (removed === undefined) return undefined;
    const messages = [];
    for (const arg of argv) {
        const name = optionName(arg);
        if (name !== undefined && Object.prototype.hasOwnProperty.call(removed, name)) {
            messages.push(`\`lumpcode ${commandName} --${name}\` was removed in 0.12.0: ${removed[name]}.`);
        }
    }
    return messages.length > 0 ? [...new Set(messages)].join('\n') : undefined;
}
