import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { ContextStatusRecord } from '../../types/ContextStatusRecord';
import { commandFailure } from '../../utils/commandFailure';
import { contextStatusRecordPath } from '../../utils/contextStatusRecordPath';
import { discoverLoadableLumpNames } from '../../utils/discoverLoadableLumpNames';
import { applyLumpConfigDefaults } from '../../utils/applyLumpConfigDefaults';
import { getJsConfigFromLumpName } from '../../utils/getJsConfigFromLumpName';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { resolveInspectBaseBranch } from '../../utils/resolveInspectBaseBranch';
import { updateContextStatusRecord } from '../../utils/updateContextStatusRecord';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
import { createCliLogger } from '../../utils/createCliLogger';
import { refreshRemoteTrackingRefs } from '../../utils/refreshRemoteTrackingRefs';
import { resolvePrimaryBranch } from '../../utils/resolvePrimaryBranches';
import { inspectLumpOnDiscoveryBranch, type BranchInspectionRunner } from '../../utils/spawnBranchDiscovery';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { globalConfigFolderPath as defaultGlobalConfigFolderPath } from '../../constants';
import { execFile } from 'node:child_process';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        lumpName: z.string().optional().describe('Name of the lump to inspect'),
        silent: z
            .boolean()
            .optional()
            .describe('Print summary lines only; omit pretty-printed status JSON (default is verbose output)'),
        discoveryBranch: z
            .string()
            .optional()
            .describe(
                'Concrete discovery branch for context filtering (must match lump discovery rules; required when rules are pattern-only)',
            ),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: {
        statusByLump: Record<string, ContextStatusRecord>;
    };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
    /** Dedicated mode's branch discovery inspection (unit tests inject a fake). */
    runBranchInspection?: BranchInspectionRunner;
}

/** Lump names with a `config.ts` or `config.js` committed on `origin/<primary>` (dedicated mode). */
function committedLumpNames(input: { projectRoot: string; primaryBranch: string }): Promise<string[]> {
    return new Promise((resolve) => {
        execFile(
            'git',
            ['ls-tree', '-r', '--name-only', `refs/remotes/origin/${input.primaryBranch}`, '--', '.lumpcode/lumps'],
            { cwd: input.projectRoot, maxBuffer: 64 * 1024 * 1024 },
            (error, stdout) => {
                if (error) return resolve([]);
                const names = new Set<string>();
                for (const line of String(stdout).split('\n')) {
                    const match = /^\.lumpcode\/lumps\/([^/]+)\/config\.(ts|js)$/.exec(line.trim());
                    if (match) names.add(match[1]!);
                }
                resolve([...names].sort());
            },
        );
    });
}

/**
 * Dedicated mode (decision 7): each lump's record is computed in the branch discovery child on a
 * discovery worktree slot at the lump's discovery branch, then written in the main worktree.
 */
async function dedicatedStatusByLump(input: {
    injections: Injections;
    localConfig: Parameters<typeof resolvePrimaryBranch>[0];
    lumpNameOpt?: string;
    discoveryBranchOpt?: string;
    json: boolean;
}): Promise<{ ok: true; lumpNames: string[]; statusByLump: Record<string, ContextStatusRecord> } | { ok: false; message: string }> {
    const { projectRoot } = input.injections;
    const globalConfigFolderPath = input.injections.globalConfigFolderPath ?? defaultGlobalConfigFolderPath;
    let primaryBranch: string;
    try {
        primaryBranch = resolvePrimaryBranch(input.localConfig);
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const logger = createCliLogger({ json: input.json });
    const refreshed = await refreshRemoteTrackingRefs({
        projectRoot,
        gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'lump-status', lockMode: 'wait', logger },
    });
    if (!refreshed.success) return { ok: false, message: `Cannot read the remote state: ${refreshed.data}` };
    const lumpNames = input.lumpNameOpt ? [input.lumpNameOpt] : await committedLumpNames({ projectRoot, primaryBranch });
    const statusByLump: Record<string, ContextStatusRecord> = {};
    for (const lumpName of lumpNames) {
        const inspected = await inspectLumpOnDiscoveryBranch({
            ...(input.injections.runBranchInspection ? { runner: input.injections.runBranchInspection } : {}),
            projectRoot,
            globalConfigFolderPath,
            logger,
            primaryBranch,
            ...(input.discoveryBranchOpt !== undefined ? { discoveryBranchOpt: input.discoveryBranchOpt } : {}),
            lumpName,
            read: { kind: 'status' },
        });
        if (!inspected.success) return { ok: false, message: `Lump "${lumpName}": ${inspected.data}` };
        const record = inspected.data.record ?? {};
        const written = await writeJsonFile({ filePath: contextStatusRecordPath({ projectRoot, lumpName }), data: record, pretty: 2 });
        if (!written.success) return { ok: false, message: `Failed to update context status record file: ${written.data}` };
        statusByLump[lumpName] = record;
    }
    return { ok: true, lumpNames, statusByLump };
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath } = injections;
    const { lumpName: rawLumpName, json: jsonOutput } = input.options;
    const show = input.options.silent !== true;

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const resolvedResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!resolvedResult.success) return commandFailure(resolvedResult.data);
    const localConfig = resolvedResult.data;
    const discoveryBranchOpt = input.options.discoveryBranch?.trim() || undefined;

    const lumpNameOpt = rawLumpName?.trim() ? rawLumpName.trim() : undefined;

    if (localConfig.mode === 'dedicated') {
        const dedicated = await dedicatedStatusByLump({
            injections,
            localConfig,
            ...(lumpNameOpt !== undefined ? { lumpNameOpt } : {}),
            ...(discoveryBranchOpt !== undefined ? { discoveryBranchOpt } : {}),
            json: !!jsonOutput,
        });
        if (!dedicated.ok) return failure({ messages: [dedicated.message] });
        if (dedicated.lumpNames.length === 0) {
            return failure({ messages: ['No lumps with a loadable config (config.ts or config.js) were found under .lumpcode/lumps.'] });
        }
        return success(statusOutput({ projectRoot, lumpNames: dedicated.lumpNames, statusByLump: dedicated.statusByLump, show, jsonOutput: !!jsonOutput }));
    }

    const lumpNames = lumpNameOpt
        ? [lumpNameOpt]
        : await discoverLoadableLumpNames({ localConfigFolderPath });

    if (lumpNames.length === 0) {
        const hint = lumpNameOpt
            ? `No lump named "${lumpNameOpt}" with a loadable config (config.ts or config.js).`
            : 'No lumps with a loadable config (config.ts or config.js) were found under .lumpcode/lumps.';
        return failure({ messages: [hint] });
    }

    const statusByLump: Record<string, ContextStatusRecord> = {};

    for (const lumpName of lumpNames) {
        const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
        if (!jsConfResult.success) {
            return failure({
                messages: [`Lump "${lumpName}": ${jsConfResult.data}`],
            });
        }
        const jsConfig = applyLumpConfigDefaults({
            jsConfig: jsConfResult.data,
            resolved: resolvedResult.data,
        });

        const baseResult = await resolveInspectBaseBranch({
            lumpName,
            lumpConfig: jsConfig,
            localConfig,
            localConfigFolderPath,
            discoveryBranchOpt,
        });
        if (!baseResult.success) {
            return failure({ messages: [baseResult.data] });
        }
        const resolvedBaseBranch = baseResult.data;

        const updateResult = await updateContextStatusRecord({
            projectRoot,
            lumpName,
            baseBranch: resolvedBaseBranch,
        });
        if (!updateResult.success) {
            const err = updateResult.data;
            const message =
                typeof err === 'string' ? err : 'message' in err ? String(err.message) : JSON.stringify(err);
            return failure({
                messages: [`Failed to refresh status for lump "${lumpName}": ${message}`],
            });
        }
        statusByLump[lumpName] = updateResult.data;
    }

    return success(statusOutput({ projectRoot, lumpNames, statusByLump, show, jsonOutput: !!jsonOutput }));
};

function statusOutput(input: {
    projectRoot: string;
    lumpNames: string[];
    statusByLump: Record<string, ContextStatusRecord>;
    show: boolean;
    jsonOutput: boolean;
}): Output {
    const { projectRoot, lumpNames, statusByLump, show, jsonOutput } = input;
    const writtenPaths = lumpNames
        .map((name) => contextStatusRecordPath({ projectRoot, lumpName: name }))
        .join(', ');

    const summary =
        lumpNames.length === 1
            ? `Updated context status record for lump "${lumpNames[0]}".`
            : `Updated context status records for ${lumpNames.length} lump(s).`;

    const messages: string[] = [];
    if (show) {
        if (jsonOutput) {
            messages.push(summary);
        } else {
            messages.push(JSON.stringify(statusByLump, null, 2));
        }
    } else {
        messages.push(summary);
        messages.push(`Wrote: ${writtenPaths}`);
    }

    return { messages, data: { statusByLump } };
}

export const command = {
    handlerMaker,
    name: 'lump-status',
    description:
        'Refresh contextStatusRecord.json from the remote git state and print the status map for one or all lumps',
    inputSchema,
} satisfies Command;
