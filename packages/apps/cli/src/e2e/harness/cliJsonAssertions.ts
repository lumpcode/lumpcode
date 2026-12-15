import { expect } from 'vitest';
import type { ContextStatus } from '@lumpcode/core';

import type { ContextStatusRecord } from '../../types/ContextStatusRecord';
import { tail, type RunCliResult } from './runCli';

function cliJsonDetail(result: RunCliResult): string {
    return tail(result.stderr || result.stdout);
}

/** Extracts `json.data` or throws with CLI output for debugging. */
function requireJsonData(result: RunCliResult, label: string): Record<string, unknown> {
    const data = result.json.data;
    if (!data || typeof data !== 'object') {
        throw new Error(`${label}: missing json.data\n${cliJsonDetail(result)}`);
    }
    return data;
}

/**
 * Context names a successful `run --json` ran: shared mode's `{ skipped: false, result }`, or
 * dedicated mode's LumpExecution (`kind: 'executed'`, `result.ranContexts`) or `kind: 'nothingToDo'`.
 */
function runContextNames(data: Record<string, unknown>): string[] | undefined {
    if (data.kind === 'nothingToDo') return [];
    if (data.kind === 'executed' && typeof data.result === 'object' && data.result !== null) {
        const ran = (data.result as { ranContexts?: unknown }).ranContexts;
        return Array.isArray(ran) ? (ran as string[]) : [];
    }
    if (data.skipped !== false || typeof data.result !== 'object' || data.result === null) return undefined;
    const contextNames = (data.result as { contextNames?: unknown }).contextNames;
    return Array.isArray(contextNames) ? (contextNames as string[]) : undefined;
}

function isLumpStatusData(
    data: Record<string, unknown>,
): data is { statusByLump: Record<string, ContextStatusRecord> } {
    const statusByLump = data.statusByLump;
    return typeof statusByLump === 'object' && statusByLump !== null && !Array.isArray(statusByLump);
}

function isDaemonStatusData(data: Record<string, unknown>): data is { running: boolean } {
    return typeof data.running === 'boolean';
}

function isDaemonStatusListData(
    data: Record<string, unknown>,
): data is { daemons: Array<{ daemonId?: string; running: boolean }> } {
    return Array.isArray(data.daemons);
}

/** Asserts `run --json` returned the given executed context names. */
export function expectRunContextNames(result: RunCliResult, expected: string[]): void {
    const data = requireJsonData(result, 'run contextNames');
    const names = runContextNames(data);
    if (names === undefined) {
        throw new Error(`run contextNames: expected successful run payload\n${cliJsonDetail(result)}`);
    }
    expect(names).toEqual(expected);
}

/**
 * Asserts `run --json` failed (non-zero exit) because `maximumNumberOfConcurrentBranches` was
 * reached, with an error naming the cap and the open branches.
 */
export function expectRunFailedTooManyOpenBranches(
    result: RunCliResult,
    input: { maximumNumberOfConcurrentBranches: number; openBranches: string[] },
): void {
    expect(result.code, cliJsonDetail(result)).not.toBe(0);
    const message = result.json.messages.join(' ');
    expect(message).toContain(`maximumNumberOfConcurrentBranches (${input.maximumNumberOfConcurrentBranches})`);
    for (const branch of input.openBranches) expect(message).toContain(branch);
}

/** Asserts `lump-status --json` reports the expected status for one context. */
export function expectLumpStatus(
    result: RunCliResult,
    input: { lumpName: string; contextName: string; status: ContextStatus },
): void {
    const data = requireJsonData(result, 'lump-status');
    if (!isLumpStatusData(data)) {
        throw new Error(`lump-status: expected statusByLump\n${cliJsonDetail(result)}`);
    }
    const lump = data.statusByLump[input.lumpName];
    if (!lump?.[input.contextName]) {
        throw new Error(
            `lump-status: missing ${input.lumpName}/${input.contextName}\n${cliJsonDetail(result)}`,
        );
    }
    expect(lump[input.contextName].status).toBe(input.status);
}

/**
 * Asserts `daemon-status --json` reports the expected running flag.
 * Accepts single-daemon detail (`--daemonId`) or the no-flag list envelope.
 */
export function expectDaemonRunning(
    result: RunCliResult,
    running: boolean,
    daemonId = 'global',
): void {
    const data = requireJsonData(result, 'daemon-status');
    if (isDaemonStatusData(data)) {
        expect(data.running).toBe(running);
        return;
    }
    if (isDaemonStatusListData(data)) {
        const entry = data.daemons.find((d) => d.daemonId === daemonId);
        expect(entry?.running ?? false).toBe(running);
        return;
    }
    throw new Error(
        `daemon-status: expected running boolean or daemons list\n${cliJsonDetail(result)}`,
    );
}
