import { describe, expect, it, vi } from 'vitest';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import { createLiveStepOutput } from './liveStepOutput';

function sink(modules?: Map<string, AgentCommandModule>) {
    const lines: string[] = [];
    const warn = vi.fn();
    const live = createLiveStepOutput({
        lumpName: 'myLump',
        write: (text) => { lines.push(text); },
        logger: { warn },
    });
    if (modules) live.setCommandModules(modules);
    return { lines, warn, onCommandOutput: live.onCommandOutput };
}

function presenterModule(
    presentOutput: NonNullable<AgentCommandModule['presentOutput']>,
): Map<string, AgentCommandModule> {
    return new Map([[
        'claude-code',
        { command: () => null, presentOutput },
    ]]);
}

describe('createLiveStepOutput', () => {
    it('writes a header and the raw chunk when no presenter is registered', () => {
        const { lines, onCommandOutput } = sink();
        const event = { contextName: 'ctx', executable: 'npm' };
        onCommandOutput({ kind: 'start', ...event, callKind: 'prompt', label: 'L' });
        onCommandOutput({ kind: 'chunk', ...event, stream: 'stdout', chunk: 'added 1 package\n' });
        onCommandOutput({ kind: 'end', ...event, succeeded: true });
        expect(lines.join('')).toBe('── ctx · prompt · L (npm, session …) ──\nadded 1 package\n');
    });

    it('writes presenter text, skips empty returns, and passes resolved outputDetail', () => {
        const seen: string[] = [];
        const { lines, onCommandOutput } = sink(presenterModule((_start) => (input) => {
            seen.push(input.outputDetail);
            return input.chunk === 'drop' ? '' : `shown ${input.chunk}`;
        }));
        const base = { contextName: 'ctx', executable: 'claude', commandName: 'claude-code' };
        onCommandOutput({ kind: 'start', ...base, callKind: 'prompt', label: 'L' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'drop' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'hello' });
        expect(lines.join('')).toBe('── ctx · prompt · L (claude-code, session …) ──\nshown hello');
        expect(seen).toEqual(['loud', 'loud']);
    });

    it('leaves chunks raw when there is no presenter, even if outputDetail is invalid', () => {
        const { lines, onCommandOutput } = sink();
        const event = {
            contextName: 'ctx',
            executable: 'npm',
            options: { outputDetail: 'verbose' },
        };
        onCommandOutput({ kind: 'start', ...event, callKind: 'prompt', label: 'L' });
        onCommandOutput({ kind: 'chunk', ...event, stream: 'stdout', chunk: 'added 1 package\n' });
        expect(lines.join('')).toBe('── ctx · prompt · L (npm, session …) ──\nadded 1 package\n');
    });

    it('warns and writes the raw chunk when the presenter throws', () => {
        const { lines, warn, onCommandOutput } = sink(presenterModule(
            (_start) => () => { throw new Error('bad frame'); },
        ));
        const base = { contextName: 'ctx', executable: 'claude', commandName: 'claude-code' };
        onCommandOutput({ kind: 'start', ...base, callKind: 'prompt', label: 'L' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: '{"type":"raw"}\n' });
        expect(lines.join('')).toBe('── ctx · prompt · L (claude-code, session …) ──\n{"type":"raw"}\n');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('bad frame'));
    });
});

describe('workflow transcript headers', () => {
    it('labels a prompt with the command and the session, then presents the output', () => {
        const { lines, onCommandOutput } = sink(presenterModule(() => (input) => `shown ${input.chunk}`));
        const base = {
            contextName: 'ctx',
            executable: 'claude',
            commandName: 'claude-code',
        };
        onCommandOutput({
            kind: 'start',
            ...base,
            callKind: 'prompt',
            label: 'Implement it',
            sessionId: 'abcdef01-2345-6789-abcd-ef1234567890',
        });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'hi' });
        onCommandOutput({ kind: 'end', ...base, succeeded: true, exitCode: 0, timedOut: false });
        expect(lines.join('')).toBe(
            '── ctx · prompt · Implement it (claude-code, session abcdef01…) ──\nshown hi',
        );
        expect(lines.join('')).not.toContain('✗');
        expect(lines.join('')).not.toContain('myLump');
    });

    it('labels a shell call and writes the raw output', () => {
        const { lines, onCommandOutput } = sink(presenterModule(() => (input) => `shown ${input.chunk}`));
        const base = {
            contextName: 'ctx',
            executable: 'sh',
            commandName: 'claude-code',
        };
        onCommandOutput({
            kind: 'start',
            ...base,
            callKind: 'shell',
            label: 'echo ok',
        });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'ok\n' });
        onCommandOutput({ kind: 'end', ...base, succeeded: true, exitCode: 0, timedOut: false });
        expect(lines.join('')).toBe('── ctx · shell · echo ok ──\nok\n');
        expect(lines.join('')).not.toContain('shown');
    });

    it('writes the exit line only when the call fails', () => {
        const { lines, onCommandOutput } = sink();
        const base = {
            contextName: 'ctx',
            executable: 'sh',
        };
        onCommandOutput({ kind: 'start', ...base, callKind: 'shell', label: 'echo ok' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'ok\n' });
        onCommandOutput({ kind: 'end', ...base, succeeded: false, exitCode: 2, timedOut: false });
        expect(lines.join('')).toBe('── ctx · shell · echo ok ──\nok\n✗ exit 2\n');
    });

    it('writes the timeout line instead of an exit code', () => {
        const { lines, onCommandOutput } = sink();
        const base = {
            contextName: 'ctx',
            executable: 'sh',
        };
        onCommandOutput({ kind: 'start', ...base, callKind: 'shell', label: 'sleep' });
        onCommandOutput({ kind: 'end', ...base, succeeded: false, exitCode: null, timedOut: true });
        expect(lines.join('')).toBe('── ctx · shell · sleep ──\n✗ timed out\n');
        expect(lines.join('')).not.toContain('✗ exit');
    });

    it('writes a log line', () => {
        const { lines, onCommandOutput } = sink();
        onCommandOutput({ kind: 'log', contextName: 'ctx', message: 'working' });
        expect(lines.join('')).toBe('· log: working\n');
    });

    it('writes the workflow end line', () => {
        const { lines, onCommandOutput } = sink();
        onCommandOutput({
            kind: 'workflowEnd',
            contextName: 'ctx',
            result: { succeeded: true, push: true, message: 'done' },
        });
        onCommandOutput({
            kind: 'workflowEnd',
            contextName: 'ctx',
            result: { succeeded: false, push: true, message: 'tests still red' },
        });
        onCommandOutput({
            kind: 'workflowEnd',
            contextName: 'other',
            result: { succeeded: true, push: false, message: 'hold' },
        });
        expect(lines.join('')).toBe(
            [
                '══ ctx · workflow: succeeded, pushed · "done" ══',
                '══ ctx · workflow: failed, pushed · "tests still red" ══',
                '══ other · workflow: succeeded, not pushed · "hold" ══',
                '',
            ].join('\n'),
        );
    });
});

describe('createLiveStepOutput options', () => {
    it('passes options.outputDetail of each start event to the presenter', () => {
        const seen: string[] = [];
        const { onCommandOutput } = sink(presenterModule((_start) => (input) => {
            seen.push(input.outputDetail);
            return input.chunk;
        }));
        const base = { contextName: 'ctx', executable: 'claude', commandName: 'claude-code' };
        onCommandOutput({
            kind: 'start',
            ...base,
            callKind: 'prompt',
            label: 'L',
            lumpVariables: { outputDetail: 'loud' },
            options: { outputDetail: 'quiet' },
        });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'a' });
        onCommandOutput({ kind: 'start', ...base, callKind: 'prompt', label: 'L', options: {} });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'b' });
        expect(seen).toEqual(['quiet', 'loud']);
    });

    it('gives the presentOutput factory the start event options', () => {
        const factory = vi.fn((_start) => (input: { chunk: string }) => input.chunk);
        const { onCommandOutput } = sink(presenterModule(factory));
        const options = { outputDetail: 'quiet', permissions: { mode: 'plan' } };
        onCommandOutput({
            kind: 'start',
            contextName: 'ctx',
            executable: 'claude',
            commandName: 'claude-code',
            callKind: 'prompt',
            label: 'L',
            options,
        });
        expect(factory).toHaveBeenCalledWith(expect.objectContaining({ options, contextName: 'ctx' }));
    });

    it('warns and uses loud for an invalid options.outputDetail, then still starts the presenter', () => {
        const seen: string[] = [];
        const factory = vi.fn((_start) => (input) => {
            seen.push(input.outputDetail);
            return input.chunk;
        });
        const { warn, onCommandOutput } = sink(presenterModule(factory));
        const base = { contextName: 'ctx', executable: 'claude', commandName: 'claude-code' };
        onCommandOutput({
            kind: 'start',
            ...base,
            callKind: 'prompt',
            label: 'L',
            options: { outputDetail: 'verbose' },
        });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'hello' });
        expect(factory).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/outputDetail[\s\S]*verbose/));
        expect(seen).toEqual(['loud']);
    });
    it('starts the next marker on its own line when a call stops mid-line', () => {
        // Grok streams text as token chunks and closes the line only at its `end` event, which a
        // timeout or a signal never lets it send.
        const { lines, onCommandOutput } = sink(presenterModule(() => (input) => input.chunk));
        const base = { contextName: 'ctx', executable: 'grok', commandName: 'claude-code' };
        onCommandOutput({ kind: 'start', ...base, callKind: 'prompt', label: 'A' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'Half a sent' });
        onCommandOutput({ kind: 'end', ...base, succeeded: false, exitCode: null, timedOut: true });
        onCommandOutput({ kind: 'start', ...base, callKind: 'prompt', label: 'B' });
        onCommandOutput({ kind: 'chunk', ...base, stream: 'stdout', chunk: 'Done' });
        onCommandOutput({ kind: 'log', message: 'note' } as never);
        expect(lines.join('')).toBe(
            '── ctx · prompt · A (claude-code, session …) ──\nHalf a sent\n✗ timed out\n'
            + '── ctx · prompt · B (claude-code, session …) ──\nDone\n· log: note\n',
        );
    });
});
