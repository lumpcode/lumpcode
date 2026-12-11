import { failure, type Failure, success, type Success, type Logger } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import type { LocalConfig } from '../../types/LocalConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { coerceResolvedProjectLocalConfig } from '../coerceResolvedProjectLocalConfig';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { lumpImportBasePath } from '../lumpDirPath';
import { preflightDiscoveryBranchWithLock } from '../preflightDiscoveryBranchWithLock';
import { resolveEffectiveDiscoveryBranch } from '../resolveEffectiveDiscoveryBranch';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import type { DaemonRunTelemetry } from '../jsConfigToRunLumpInput';
import {
    runLumpFromJsConfig,
    toRunLumpMessageFailure,
    workspacePathBusyFailure,
    type RunLumpFromJsConfigFailure,
    type RunLumpFromJsConfigSuccess,
} from '../runLumpFromJsConfig';
import { isWorkspacePathBusyError } from '../workspacePathLock';
import type { WorkspaceLockMode } from '../workspaceFileLock';

export type RunLumpFromLumpNameSuccess =
    | RunLumpFromJsConfigSuccess
    | {
          skipped: true;
          reason: 'disabled';
          reasonDetail: string;
      };

type DedicatedPhase1Data = {
    jsConfig: LumpJsConfig;
    disabled: boolean;
};

export async function runLumpFromLumpName(input: {
    lumpName: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    sourceProjectRoot: string;
    lockMode?: WorkspaceLockMode;
    projectName?: string;
    logger: Logger;
    localConfig?: LocalConfig | ResolvedProjectLocalConfig;
    /** Pre-resolved discovery branch (dedicated). When omitted, resolved from lump config. */
    effectiveDiscoveryBranch?: string;
    /** Raw CLI `--discoveryBranch` for shared-mode warn-and-ignore. */
    discoveryBranchOpt?: string;
    /** When aborted, in-flight commands are killed and the lump run stops. */
    signal?: AbortSignal;
    /** Daemon tick only: report the active context on the in-flight lump line. */
    daemonRunTelemetry?: DaemonRunTelemetry;
    /** When set, step output is written here as it arrives. */
    liveStepWrite?: (text: string) => void;
    /** Run this context. Depends-on still applies. Priority does not. */
    contextName?: string;
}): Promise<Success<RunLumpFromLumpNameSuccess> | Failure<RunLumpFromJsConfigFailure>> {
    const {
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        sourceProjectRoot,
        lockMode = 'fail',
        projectName,
        logger,
        localConfig: providedLocalConfig,
        effectiveDiscoveryBranch: providedDiscoveryBranch,
        discoveryBranchOpt,
        signal: providedSignal,
        daemonRunTelemetry,
        liveStepWrite,
        contextName,
    } = input;
    const signal = providedSignal ?? new AbortController().signal;

    const resolvedResult = await coerceResolvedProjectLocalConfig({
        localConfigFolderPath,
        localConfig: providedLocalConfig,
    });
    if (!resolvedResult.success) {
        return failure(toRunLumpMessageFailure(resolvedResult.data));
    }
    const resolved = resolvedResult.data;
    const localConfig = resolved;
    const workspaceStrategy = localConfig.workspaceStrategy;

    if (discoveryBranchOpt?.trim() && localConfig.mode === 'shared') {
        logger.info(
            '--discoveryBranch is ignored in shared mode; discovery workspace state is operator-managed.',
        );
    }

    if (localConfig.mode === 'shared') {
        const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath, logger });
        if (!jsConfResult.success) {
            return failure(toRunLumpMessageFailure(jsConfResult.data));
        }

        const jsConfig = applyLumpConfigDefaults({
            jsConfig: jsConfResult.data,
            resolved,
        });

        const disabledResult = await resolveLumpDisabled(jsConfig.disabled, {
            importBasePath: lumpImportBasePath({ localConfigFolderPath, lumpName }),
        });
        if (!disabledResult.success) {
            return failure(toRunLumpMessageFailure(disabledResult.data));
        }
        if (disabledResult.data.disabled) {
            return success<RunLumpFromLumpNameSuccess>({
                skipped: true,
                reason: 'disabled',
                reasonDetail: `Lump "${lumpName}" is disabled; skipping run.`,
            });
        }

        return runLumpFromJsConfig({
            jsConfig,
            lumpName,
            localConfigFolderPath,
            globalConfigFolderPath,
            sourceProjectRoot,
            lockMode,
            projectName,
            logger,
            localConfig,
            signal,
            daemonRunTelemetry,
            liveStepWrite,
            contextName,
        });
    }

    let effectiveDiscoveryBranch: string;
    if (providedDiscoveryBranch !== undefined) {
        effectiveDiscoveryBranch = providedDiscoveryBranch;
    } else {
        const discoveryResult = await resolveEffectiveDiscoveryBranch({
            discoveryBranchOpt,
            lumpName,
            localConfigFolderPath,
            localConfig,
            logger,
        });
        if (!discoveryResult.success) {
            return failure(toRunLumpMessageFailure(discoveryResult.data));
        }
        effectiveDiscoveryBranch = discoveryResult.data;
    }

    const phase1Result = await preflightDiscoveryBranchWithLock<DedicatedPhase1Data>({
        sourceProjectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        localConfig,
        discoveryBranch: effectiveDiscoveryBranch,
        lumpName,
        lockMode,
        projectName,
        logger,
        holdForRun: true,
        workspaceStrategy,
        fn: async () => {
            const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath, logger });
            if (!jsConfResult.success) {
                return failure(jsConfResult.data);
            }

            const jsConfig = applyLumpConfigDefaults({
                jsConfig: jsConfResult.data,
                resolved,
            });

            const disabledResult = await resolveLumpDisabled(jsConfig.disabled, {
                importBasePath: lumpImportBasePath({ localConfigFolderPath, lumpName }),
            });
            if (!disabledResult.success) {
                return failure(disabledResult.data);
            }
            if (disabledResult.data.disabled) {
                return success({ jsConfig, disabled: true });
            }

            return success({ jsConfig, disabled: false });
        },
    });

    if (!phase1Result.success) {
        const err = phase1Result.data;
        if (typeof err === 'string') {
            return failure(toRunLumpMessageFailure(err));
        }
        if (isWorkspacePathBusyError(err)) {
            return failure(workspacePathBusyFailure(err));
        }
        return failure(toRunLumpMessageFailure(String(err)));
    }

    const { data: phase1Data, releaseLock } = phase1Result.data;

    if (phase1Data.disabled) {
        if (releaseLock) {
            await releaseLock();
        }
        return success<RunLumpFromLumpNameSuccess>({
            skipped: true,
            reason: 'disabled',
            reasonDetail: `Lump "${lumpName}" is disabled; skipping run.`,
        });
    }

    return runLumpFromJsConfig({
        jsConfig: phase1Data.jsConfig,
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        sourceProjectRoot,
        lockMode,
        projectName,
        logger,
        localConfig,
        releaseLock,
        signal,
        effectiveDiscoveryBranch,
        daemonRunTelemetry,
        liveStepWrite,
        contextName,
    });
}
