import { failure, type Failure, success, type Success, type Logger } from '@lumpcode/core';

import type { LocalConfig } from '../../types/LocalConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { coerceResolvedProjectLocalConfig } from '../coerceResolvedProjectLocalConfig';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { lumpImportBasePath } from '../lumpDirPath';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import type { DaemonRunTelemetry } from '../jsConfigToRunLumpInput';
import {
    runLumpFromJsConfig,
    toRunLumpMessageFailure,
    type RunLumpFromJsConfigFailure,
    type RunLumpFromJsConfigSuccess,
} from '../runLumpFromJsConfig';

export type RunLumpFromLumpNameSuccess =
    | RunLumpFromJsConfigSuccess
    | {
          skipped: true;
          reason: 'disabled';
          reasonDetail: string;
      };

export async function runLumpFromLumpName(input: {
    lumpName: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    sourceProjectRoot: string;
    projectName?: string;
    logger: Logger;
    localConfig?: LocalConfig | ResolvedProjectLocalConfig;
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
        projectName,
        logger,
        localConfig: providedLocalConfig,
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

    if (localConfig.mode === 'dedicated') {
        return failure(
            toRunLumpMessageFailure(
                'Dedicated mode runs through `lumpcode run` (the worker\'s planner and executor); runLumpFromLumpName serves shared mode only.',
            ),
        );
    }

    if (discoveryBranchOpt?.trim()) {
        logger.info(
            '--discoveryBranch is ignored in shared mode; discovery workspace state is operator-managed.',
        );
    }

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
        projectName,
        logger,
        localConfig,
        signal,
        daemonRunTelemetry,
        liveStepWrite,
        contextName,
    });
}
