import * as path from 'node:path';

import { failure, getToDoContextList, success, type Failure, type Logger, type LumpTrigger, type Success } from '@lumpcode/core';

import type {
    BranchDiscoveryInput,
    BranchDiscoveryLines,
    BranchDiscoveryResult,
    BranchInspectInput,
    BranchInspectResult,
    DiscoveredLine,
} from '../../types/BranchDiscovery';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { buildContextStatusRecord } from '../buildContextStatusRecord';
import { ensureDiscoveryWorktreeLatest, type DiscoveryWorktree } from '../ensureDiscoveryWorktreeLatest';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { authoringVersionWarnings, lumpAuthoringPackages } from '../lumpAuthoringPackages';
import { lumpImportBasePath } from '../lumpDirPath';
import { planLumpFromJsConfig } from '../planLumpFromJsConfig';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolveInspectBaseBranch } from '../resolveInspectBaseBranch';
import { discoveryRulesMatchScanBranch, firstExactDiscoveryRule, normalizeDiscoveryRules } from '../resolveLumpBranches';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { setContextToFinishedStatus } from '../setContextToFinishedStatus';

type ChildContext = {
    projectRoot: string;
    globalConfigFolderPath: string;
    logger: Logger;
    slotWaitTimeoutMs?: number;
    /** A signal to the child: stops a slot move (its `refreshCommand` is killed) and frees the slot. */
    signal?: AbortSignal;
    /**
     * Read this tree instead of taking a discovery worktree slot, with `project.json` from its
     * disk (unit tests of the inspection commands, which have no remote).
     */
    tree?: { path: string; sha: string };
    /** Called once the slot is in place, before the read (user code) starts: the parent's read timeout starts there. */
    onReading?: () => void;
};

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Config read by a worker process: `project.json` at `origin/<primary>`, `local.json` from the main worktree. */
async function readWorkerConfig(ctx: ChildContext): Promise<Success<ResolvedProjectLocalConfig> | Failure<string>> {
    return readProjectLocalConfig({
        localConfigFolderPath: path.join(ctx.projectRoot, '.lumpcode'),
        projectJsonSource: ctx.tree ? 'disk' : 'originPrimary',
    });
}

async function takeSlot(ctx: ChildContext, resolved: ResolvedProjectLocalConfig, branch: string, poolSize?: number) {
    if (ctx.tree) {
        return success<DiscoveryWorktree>({ slot: 0, path: ctx.tree.path, sha: ctx.tree.sha, moved: false, release: async () => undefined });
    }
    return ensureDiscoveryWorktreeLatest({
        projectRoot: ctx.projectRoot,
        globalConfigFolderPath: ctx.globalConfigFolderPath,
        projectName: resolved.projectName,
        branch,
        maxDiscoveryWorktrees: poolSize ?? resolved.maxDiscoveryWorktrees ?? resolved.maxParallelRun ?? 1,
        envFiles: resolved.envFiles ?? [],
        ...(resolved.refreshCommand ? { refreshCommand: resolved.refreshCommand } : {}),
        logger: ctx.logger,
        ...(ctx.slotWaitTimeoutMs !== undefined ? { slotWaitTimeoutMs: ctx.slotWaitTimeoutMs } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
}

type LoadedLump = { jsConfig: LumpJsConfig; rules: string[]; disabled: boolean; slotConfigFolder: string };

async function loadLumpAtSlot(input: {
    slot: DiscoveryWorktree;
    lumpName: string;
    resolved: ResolvedProjectLocalConfig;
    logger: Logger;
}): Promise<Success<LoadedLump> | Failure<string>> {
    const slotConfigFolder = path.join(input.slot.path, '.lumpcode');
    const loaded = await getJsConfigFromLumpName({ lumpName: input.lumpName, localConfigFolderPath: slotConfigFolder, logger: input.logger });
    if (!loaded.success) return loaded;
    const jsConfig = applyLumpConfigDefaults({ jsConfig: loaded.data, resolved: input.resolved });
    for (const warning of authoringVersionWarnings(lumpAuthoringPackages({ localConfigFolderPath: slotConfigFolder, lumpName: input.lumpName }))) {
        input.logger.warn(warning);
    }
    const rules = normalizeDiscoveryRules({ lumpConfig: jsConfig, primaryBranch: resolvePrimaryBranch(input.resolved) });
    if (!rules.success) return rules;
    const disabled = await resolveLumpDisabled(jsConfig.disabled, {
        importBasePath: lumpImportBasePath({ localConfigFolderPath: slotConfigFolder, lumpName: input.lumpName }),
    });
    if (!disabled.success) return disabled;
    return success({ jsConfig, rules: rules.data, disabled: disabled.data.disabled, slotConfigFolder });
}

async function readLine(input: {
    ctx: ChildContext;
    slot: DiscoveryWorktree;
    branch: string;
    lump: LoadedLump;
    lumpName: string;
    trigger: LumpTrigger;
    resolved: ResolvedProjectLocalConfig;
}): Promise<DiscoveredLine> {
    const { ctx, slot, branch, lump, lumpName, trigger, resolved } = input;
    const base = { lumpName, discoveryBranch: branch, sha: slot.sha, trigger };
    const runInput = await jsConfigToRunLumpInput({
        config: lump.jsConfig,
        lumpName,
        localConfigFolderPath: lump.slotConfigFolder,
        globalConfigFolderPath: ctx.globalConfigFolderPath,
        projectBaseBranch: resolvePrimaryBranch(resolved),
        executionWorkspacePath: slot.path,
        trigger,
        localConfig: resolved,
        effectiveDiscoveryBranch: branch,
        skipPostWorkspaceHooks: true,
        logger: ctx.logger,
    });
    if (!runInput.success) return { ...base, baseBranch: branch, contexts: [], error: runInput.data };
    const todo = await getToDoContextList({
        getContextListFn: runInput.data.getContextListFn,
        lumpVariables: runInput.data.lumpVariables ?? {},
        trigger,
        gitCommitMessageFn: runInput.data.gitCommitMessageFn!,
        projectRoot: slot.path,
        baseBranch: runInput.data.baseBranch,
        logger: ctx.logger,
        // The caller refreshed the tracking refs before branch discovery; the move refreshed this branch.
        refreshRemoteTrackingRefsFn: async () => success(undefined),
    });
    if (!todo.success) return { ...base, baseBranch: runInput.data.baseBranch, contexts: [], error: todo.data.message };
    const ruleIndex = lump.rules.findIndex((rule) => discoveryRulesMatchScanBranch({ rules: [rule], scanBranch: branch }));
    return {
        ...base,
        baseBranch: runInput.data.baseBranch,
        contexts: todo.data.map((context) => ({
            name: context.name,
            priority: context.options?.priority || 0,
            dependsOnContexts: context.options?.dependsOnContexts ?? [],
        })),
        discoveryRuleIndex: ruleIndex,
        numberOfContextsPerBranch: runInput.data.numberOfContextsPerBranch ?? 1,
        ...(lump.jsConfig.maximumNumberOfConcurrentBranches !== undefined
            ? { maximumNumberOfConcurrentBranches: lump.jsConfig.maximumNumberOfConcurrentBranches }
            : {}),
    };
}

/**
 * The branch discovery child's body (decisions 4, 5a): brings a discovery worktree slot to the
 * branch's latest sha (`ensureDiscoveryWorktreeLatest`, which takes the slot lock), then with the
 * slot as the tree the configs load from, reads each lump once per trigger: config, disabled,
 * discovery rules, context sourcing with the trigger, statuses, the `toDo` contexts whose
 * `dependsOnContexts` are finished. A config or contexts error becomes that line's `error`; the
 * other lumps still read. The slot lock is released on every path.
 */
export async function discoverBranch(
    input: ChildContext & { discovery: BranchDiscoveryInput },
): Promise<Success<BranchDiscoveryResult> | Failure<string>> {
    const { discovery, logger } = input;
    const config = await readWorkerConfig(input);
    if (!config.success) return config;
    const resolved = config.data;

    const slot = await takeSlot(input, resolved, discovery.branch, discovery.maxDiscoveryWorktrees);
    if (!slot.success) return success({ ok: false as const, branch: discovery.branch, ...slot.data });
    input.onReading?.();
    try {
        const result: BranchDiscoveryLines = { ok: true, branch: discovery.branch, sha: slot.data.sha, moved: slot.data.moved, lines: [] };
        for (const { lumpName, triggers } of discovery.lumps) {
            let lump: LoadedLump;
            try {
                const loaded = await loadLumpAtSlot({ slot: slot.data, lumpName, resolved, logger });
                if (!loaded.success) {
                    for (const trigger of triggers) {
                        result.lines.push({ lumpName, discoveryBranch: discovery.branch, sha: slot.data.sha, trigger, baseBranch: discovery.branch, contexts: [], error: loaded.data });
                    }
                    continue;
                }
                lump = loaded.data;
            } catch (error) {
                for (const trigger of triggers) {
                    result.lines.push({ lumpName, discoveryBranch: discovery.branch, sha: slot.data.sha, trigger, baseBranch: discovery.branch, contexts: [], error: errorMessage(error) });
                }
                continue;
            }
            if (lump.disabled) {
                (result.skipped ??= []).push({ lumpName, reason: 'disabled', message: `Lump "${lumpName}" is disabled; skipping run.` });
                continue;
            }
            if (!discoveryRulesMatchScanBranch({ rules: lump.rules, scanBranch: discovery.branch })) {
                (result.skipped ??= []).push({
                    lumpName,
                    reason: 'notDiscoveryBranch',
                    message: `Lump "${lumpName}" discovery rules [${lump.rules.join(', ')}] do not match ${discovery.branch}`,
                });
                continue;
            }
            for (const trigger of triggers) {
                // local.json `disabled` pauses the worker's scheduled work; a manual `run` is unaffected.
                if (resolved.disabled === true && trigger !== 'run') {
                    (result.skipped ??= []).push({ lumpName, reason: 'disabled', message: `Lumps are disabled on this machine (local.json); skipping ${trigger}.` });
                    continue;
                }
                try {
                    result.lines.push(await readLine({ ctx: input, slot: slot.data, branch: discovery.branch, lump, lumpName, trigger, resolved }));
                } catch (error) {
                    result.lines.push({ lumpName, discoveryBranch: discovery.branch, sha: slot.data.sha, trigger, baseBranch: discovery.branch, contexts: [], error: errorMessage(error) });
                }
            }
        }
        return success(result);
    } finally {
        await slot.data.release();
    }
}

/**
 * Dedicated-mode inspection on a slot at the lump's discovery branch (decision 7): `lump-plan`
 * (`planLumpFromJsConfig`), `lump-status` (`buildContextStatusRecord`) and `context-status`
 * (`setContextToFinishedStatus`, then the record). With `explicitBranch: false`, a lump whose
 * first discovery branch is another one gets `redirect` back. The slot lock is released on
 * every path.
 */
export async function inspectBranch(
    input: ChildContext & { inspect: BranchInspectInput },
): Promise<Success<BranchInspectResult> | Failure<string>> {
    const { inspect, logger } = input;
    const config = await readWorkerConfig(input);
    if (!config.success) return config;
    const resolved = config.data;

    const slot = await takeSlot(input, resolved, inspect.branch);
    if (!slot.success) return success({ ok: false as const, branch: inspect.branch, ...slot.data });
    input.onReading?.();
    const done = (fields: { plan?: unknown; authoringPackages?: unknown[]; record?: Record<string, never> | object; error?: string }) =>
        success({ ok: true as const, branch: inspect.branch, sha: slot.data.sha, ...fields } as BranchInspectResult);
    // Config warnings print once per process: keep them for the plan output, as an in-process plan does.
    const loadWarnings: string[] = [];
    const loadLogger: Logger = {
        ...logger,
        warn: (message) => {
            loadWarnings.push(message);
            if (inspect.read.kind !== 'plan') logger.warn(message);
        },
        child: () => loadLogger,
    };
    try {
        const lump = await loadLumpAtSlot({ slot: slot.data, lumpName: inspect.lumpName, resolved, logger: loadLogger });
        if (!lump.success) {
            const prefix = inspect.read.kind === 'plan' ? loadWarnings : [];
            return done({ error: [...prefix, inspect.read.kind === 'plan' ? lump.data : `Lump "${inspect.lumpName}": ${lump.data}`].join('\n') });
        }
        if (!inspect.explicitBranch) {
            const first = firstExactDiscoveryRule(lump.data.rules);
            if (first === undefined) {
                return done({ error: `Lump "${inspect.lumpName}" discovery rules are pattern-only; pass --discoveryBranch <concrete branch>` });
            }
            if (first !== inspect.branch) {
                return success({ ok: true as const, branch: inspect.branch, sha: slot.data.sha, redirect: first });
            }
        }
        const slotConfigFolder = lump.data.slotConfigFolder;
        if (inspect.read.kind === 'plan') {
            const planned = await planLumpFromJsConfig({
                lumpName: inspect.lumpName,
                localConfigFolderPath: slotConfigFolder,
                globalConfigFolderPath: input.globalConfigFolderPath,
                projectRoot: slot.data.path,
                localConfig: resolved,
                depth: inspect.read.depth,
                ...(inspect.read.todoOnly !== undefined ? { todoOnly: inspect.read.todoOnly } : {}),
                ...(inspect.read.contextName !== undefined ? { contextName: inspect.read.contextName } : {}),
                discoveryBranchOpt: inspect.branch,
            });
            if (!planned.success) {
                return done({ error: [...loadWarnings.filter((w) => !planned.data.includes(w)), planned.data].join('\n') });
            }
            const warnings = [...new Set([...loadWarnings, ...(planned.data.warnings ?? [])])];
            return done({
                plan: { ...planned.data, ...(warnings.length > 0 ? { warnings } : {}) },
                authoringPackages: lumpAuthoringPackages({ localConfigFolderPath: slotConfigFolder, lumpName: inspect.lumpName }),
            });
        }
        const rawBase = lump.data.jsConfig.baseBranch;
        if (rawBase !== undefined && (typeof rawBase !== 'string' || !rawBase.trim()) && inspect.read.kind === 'contextStatus') {
            return done({ error: `Lump "${inspect.lumpName}" baseBranch must be a concrete branch string for context-status.` });
        }
        const baseBranch = await resolveInspectBaseBranch({
            lumpName: inspect.lumpName,
            lumpConfig: lump.data.jsConfig,
            localConfig: resolved,
            localConfigFolderPath: slotConfigFolder,
            discoveryBranchOpt: inspect.branch,
        });
        if (!baseBranch.success) return done({ error: baseBranch.data });
        if (inspect.read.kind === 'contextStatus' && inspect.read.setToFinished) {
            const finished = await setContextToFinishedStatus({
                projectRoot: slot.data.path,
                contextName: inspect.read.contextName,
                lumpName: inspect.lumpName,
                baseBranch: baseBranch.data,
                gitLock: {
                    globalConfigFolderPath: input.globalConfigFolderPath,
                    gitCwd: slot.data.path,
                    lumpName: inspect.lumpName,
                    lockMode: 'wait',
                    projectName: resolved.projectName,
                    logger,
                },
            });
            if (!finished.success) return done({ error: finished.data });
        }
        const record = await buildContextStatusRecord({
            projectRoot: slot.data.path,
            lumpName: inspect.lumpName,
            baseBranch: baseBranch.data,
            globalConfigFolderPath: input.globalConfigFolderPath,
        });
        return record.success ? done({ record: record.data }) : done({ error: record.data });
    } catch (error) {
        return failure(errorMessage(error));
    } finally {
        await slot.data.release();
    }
}
