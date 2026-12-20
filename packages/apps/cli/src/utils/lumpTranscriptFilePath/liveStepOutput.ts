import type { CommandOutputEvent, Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { OutputDetail } from '../../types/OutputDetail';
import type { PresentOutputFn } from '../../types/PresentOutputFn';
import { resolveOutputDetail } from './resolveOutputDetail';

function formatWorkflowCallHeader(event: Extract<CommandOutputEvent, { kind: 'start' }>): string {
    const label = event.label ?? '';
    if (event.callKind === 'shell') {
        return `── ${event.contextName} · shell · ${label} ──\n`;
    }
    const command = event.commandName ?? event.executable;
    const sessionPrefix = (event.sessionId ?? '').slice(0, 8);
    return `── ${event.contextName} · prompt · ${label} (${command}, session ${sessionPrefix}…) ──\n`;
}

function formatWorkflowEnd(event: Extract<CommandOutputEvent, { kind: 'workflowEnd' }>): string {
    const status = event.result.succeeded ? 'succeeded' : 'failed';
    const pushed = event.result.push ? 'pushed' : 'not pushed';
    const message = event.result.message ?? '';
    return `══ ${event.contextName} · workflow: ${status}, ${pushed} · "${message}" ══\n`;
}

export function createLiveStepOutput({
    write,
    logger,
}: {
    lumpName: string;
    write: (text: string) => void;
    logger: Pick<Logger, 'warn'>;
}): {
    onCommandOutput: (event: CommandOutputEvent) => void;
    setCommandModules: (modules: ReadonlyMap<string, AgentCommandModule>) => void;
} {
    let modules: ReadonlyMap<string, AgentCommandModule> = new Map();
    let presenter: PresentOutputFn | undefined;
    let outputDetail: OutputDetail = 'loud';

    // A call can stop mid-line (Grok streams token chunks and closes the line at its `end`
    // event, which a timeout or a signal never lets it send): markers start on their own line.
    let lineOpen = false;

    const safeWrite = (text: string) => {
        if (!text) return;
        lineOpen = !text.endsWith('\n');
        try {
            write(text);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn(`Failed to write live step output: ${message}`);
        }
    };

    const writeMarker = (text: string) => safeWrite(lineOpen ? `\n${text}` : text);

    const onCommandOutput = (event: CommandOutputEvent) => {
        if (event.kind === 'log') {
            writeMarker(`· log: ${event.message}\n`);
            return;
        }

        if (event.kind === 'workflowEnd') {
            writeMarker(formatWorkflowEnd(event));
            return;
        }

        if (event.kind === 'start') {
            writeMarker(formatWorkflowCallHeader(event));
            presenter = undefined;
            if (event.callKind === 'shell') return;
            const commandName = event.commandName;
            const factory = commandName ? modules.get(commandName)?.presentOutput : undefined;
            if (!factory) return;
            const options = event.options ?? {};
            outputDetail = resolveOutputDetail({ options, logger });
            try {
                presenter = factory({
                    lumpVariables: event.lumpVariables ?? {},
                    options,
                    contextName: event.contextName,
                    executable: event.executable,
                    ...(event.commandName !== undefined ? { commandName: event.commandName } : {}),
                });
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                logger.warn(`presentOutput failed to start: ${message}`);
            }
            return;
        }

        if (event.kind === 'end') {
            if (event.succeeded === false) {
                writeMarker(event.timedOut ? '✗ timed out\n' : `✗ exit ${event.exitCode}\n`);
            }
            presenter = undefined;
            return;
        }

        if (event.kind !== 'chunk') {
            return;
        }

        if (!presenter) {
            safeWrite(event.chunk);
            return;
        }

        try {
            const presented = presenter({
                stream: event.stream,
                chunk: event.chunk,
                outputDetail,
            });
            if (typeof presented === 'string') safeWrite(presented);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn(`presentOutput failed: ${message}`);
            safeWrite(event.chunk);
        }
    };

    return {
        onCommandOutput,
        setCommandModules: (next) => {
            modules = next;
        },
    };
}
