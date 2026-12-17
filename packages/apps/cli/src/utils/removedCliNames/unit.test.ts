import { describe, expect, it } from 'vitest';

import { removedCliNameMessage } from './main';

describe('removedCliNameMessage', () => {
    it.each([
        [['daemon-status'], '`lumpcode daemon-status` was removed in 0.12.0', '`lumpcode worker-status`'],
        [['daemon-status', '--json'], '`lumpcode daemon-status` was removed in 0.12.0', '`lumpcode worker-status`'],
        [['daemon-log', '--daemonId', 'main'], '`lumpcode daemon-log` was removed in 0.12.0', '`lumpcode worker-log`'],
        [['supervisor-log'], '`lumpcode supervisor-log` was removed in 0.12.0', '`lumpcode worker-log`'],
        [['supervise'], '`lumpcode supervise` was removed in 0.12.0', '`lumpcode start`'],
    ])('%o names the command that replaces it', (argv, removed, replacement) => {
        const message = removedCliNameMessage(argv);
        expect(message).toContain(removed);
        expect(message).toContain(replacement);
    });

    it.each([
        [['start', '--include', 'alpha'], '--include'],
        [['start', '--exclude=beta'], '--exclude'],
        [['start', '--daemonId', 'nightly'], '--daemonId'],
        [['start', '--cronSetup', '0 * * * *'], '--cronSetup'],
        [['start', '--superviseOnly'], '--superviseOnly'],
        [['start', '--lumpName', 'alpha'], '--lumpName'],
        [['stop', '--all'], '--all'],
        [['stop', '--daemonId', 'main'], '--daemonId'],
        [['restart', '--daemonId', 'main'], '--daemonId'],
    ])('%o says to commit a group, with the groups page', (argv, flag) => {
        const message = removedCliNameMessage(argv);
        expect(message).toContain(`\`lumpcode ${argv[0]} ${flag}\` was removed in 0.12.0`);
        expect(message).toContain('commit a group');
        expect(message).toContain('https://www.lumpcode.com/docs/config/groups');
    });

    it('start --foreground names start, then worker-log', () => {
        const message = removedCliNameMessage(['start', '--foreground']);
        expect(message).toContain('`lumpcode start --foreground` was removed in 0.12.0');
        expect(message).toContain('`lumpcode start`, then `lumpcode worker-log`');
    });

    it('transcript --stamp names --execution', () => {
        expect(removedCliNameMessage(['transcript', '--stamp', '2026-01-01'])).toContain('`lumpcode transcript --execution <id>`');
    });

    it('names every removed option of one call, once each', () => {
        const message = removedCliNameMessage(['start', '--include', 'a', '--include', 'b', '--foreground']);
        expect(message?.split('\n')).toHaveLength(2);
    });

    it.each([
        [[]],
        [['--version']],
        [['start']],
        [['start', '--maxParallelRun', '2', '--verbose']],
        [['stop', '--force']],
        [['restart', '--maxParallelRun', '3']],
        [['worker-status', '--json']],
        [['worker-log', '--process', 'orchestrator', '--execution', 'le-1']],
        [['run', '--lumpName', 'alpha', '--include', 'x']],
        [['cancel', 'le-1', '--lumpName', 'alpha']],
        [['transcript', '--execution', 'le-1', '--list']],
        [['dashboard']],
    ])('%o uses no removed name', (argv) => {
        expect(removedCliNameMessage(argv)).toBeUndefined();
    });
});
