import * as z from 'zod';

import { success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { commandFailure } from '../../utils/commandFailure';
import {
    authoringVersionWarnings,
    formatAuthoringPackageLine,
    lumpAuthoringPackages,
    type AuthoringPackageEntry,
} from '../../utils/lumpAuthoringPackages';
import { writeAuthoringTypes } from '../../utils/writeAuthoringTypes';
import {
    planLumpFromJsConfig,
    type LumpPlanDepth,
    type PlanLumpOutput,
} from '../../utils/planLumpFromJsConfig';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
import { createCliLogger } from '../../utils/createCliLogger';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { resolvePrimaryBranch } from '../../utils/resolvePrimaryBranches';
import { inspectLumpOnDiscoveryBranch, type BranchInspectionRunner } from '../../utils/spawnBranchDiscovery';
import { globalConfigFolderPath, localConfigFolderPath } from '../../constants';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        contexts: z
            .boolean()
            .optional()
            .describe('Include resolved context list (names and variables)'),
        todoOnly: z
            .boolean()
            .optional()
            .describe('With --contexts or --plan: only contexts run would pick next'),
        plan: z
            .boolean()
            .optional()
            .describe('Full dry-run: branch, workspace git commands, batch, and skip reasons'),
        contextName: z
            .string()
            .optional()
            .describe('Scope contexts and plan to a single context name'),
        discoveryBranch: z
            .string()
            .optional()
            .describe(
                'Concrete discovery branch for context filtering (must match lump discovery rules; required when rules are pattern-only)',
            ),
    }),
    arguments: z.object({
        lumpName: z.string().describe('The name of the lump to preview'),
    }),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: PlanLumpOutput & {
        /** Which copy of each authoring package the lump imports (`lumpcode`, `@lumpcode/*`). */
        authoringPackages: AuthoringPackageEntry[];
    };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Dedicated mode's branch discovery inspection (unit tests inject a fake). */
    runBranchInspection?: BranchInspectionRunner;
}

function resolveDepth(options: Input['options']): LumpPlanDepth {
    if (options.plan) return 'plan';
    if (options.contexts) return 'contexts';
    return 'validate';
}

function formatHumanPlan(data: PlanLumpOutput, todoOnly?: boolean): string[] {
    const lines: string[] = [
        `Lump "${data.lumpName}" is valid.`,
    ];
    for (const warning of data.warnings ?? []) {
        lines.push(warning);
    }
    lines.push(
        `discoveryBranch: ${data.discoveryBranch}`,
        `baseBranch: ${data.baseBranch}`,
        `executionWorkspacePath: ${data.executionWorkspacePath}`,
        `disabled: ${data.disabled}`,
    );
    if (data.agent !== undefined) {
        const command = data.agent.module ? 'imported module' : data.agent.command ?? 'no default command';
        const model = data.agent.model !== undefined ? ` (model ${data.agent.model})` : '';
        lines.push(`agent: ${command}${model}`);
    }

    if (data.contexts) {
        lines.push(`contexts (${data.contexts.length}):`);
        for (const ctx of data.contexts) {
            lines.push(`  - ${ctx.name}`);
        }
    }

    if (todoOnly && data.todoContextNames?.length) {
        lines.push(`todoOnly filter: ${data.todoContextNames.join(', ')}`);
    }

    if (data.plan) {
        if (data.plan.skipped) {
            lines.push(`plan: skipped (${data.plan.skipped.reason})`);
            lines.push(`  ${data.plan.skipped.reasonDetail}`);
        } else {
            const contextNames = data.plan.contextNames ?? [];
            if (contextNames.length === 0) {
                lines.push('plan: no todo contexts');
            } else {
                lines.push(`plan branch: ${data.plan.branchName ?? '(none)'}`);
                lines.push(`plan batch contexts: ${contextNames.join(', ')}`);
                if (data.plan.setupWorkspaceCommand) {
                    lines.push('setupWorkspaceCommand:');
                    lines.push(`  ${data.plan.setupWorkspaceCommand}`);
                }
                if (data.plan.teardownWorkspaceCommand) {
                    lines.push(`teardownWorkspaceCommand: ${data.plan.teardownWorkspaceCommand}`);
                }
            }
        }
    }

    return lines;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const lumpName = input.arguments.lumpName;
    const depth = resolveDepth(input.options);

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const typesResult = await writeAuthoringTypes({ projectRoot });
    const typesWarnings = typesResult.success ? [] : [`Editor types not written: ${typesResult.data}`];

    const contextName = input.options.contextName?.trim() || undefined;
    const discoveryBranchOpt = input.options.discoveryBranch?.trim() || undefined;
    const configResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!configResult.success) return commandFailure(configResult.data);

    let planResult: Awaited<ReturnType<typeof planLumpFromJsConfig>>;
    /** Dedicated mode: the child loaded the config, so it reports which authoring packages it imported. */
    let childAuthoringPackages: AuthoringPackageEntry[] | undefined;
    if (configResult.data.mode === 'dedicated') {
        // Dedicated mode: read on a discovery worktree slot at the lump's discovery branch, in
        // the branch discovery child, never from the main worktree's tree (decision 7).
        let primaryBranch: string;
        try {
            primaryBranch = resolvePrimaryBranch(configResult.data);
        } catch (error) {
            return commandFailure(error instanceof Error ? error.message : String(error));
        }
        const inspected = await inspectLumpOnDiscoveryBranch({
            ...(injections.runBranchInspection ? { runner: injections.runBranchInspection } : {}),
            projectRoot,
            globalConfigFolderPath,
            logger: createCliLogger({ json: !!input.options.json }),
            primaryBranch,
            ...(discoveryBranchOpt !== undefined ? { discoveryBranchOpt } : {}),
            lumpName,
            read: {
                kind: 'plan',
                depth,
                ...(input.options.todoOnly !== undefined ? { todoOnly: input.options.todoOnly } : {}),
                ...(contextName !== undefined ? { contextName } : {}),
            },
        });
        planResult = inspected.success ? { success: true, data: inspected.data.plan as PlanLumpOutput } : inspected;
        if (inspected.success) childAuthoringPackages = inspected.data.authoringPackages ?? [];
    } else {
        planResult = await planLumpFromJsConfig({
            lumpName,
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth,
            todoOnly: input.options.todoOnly,
            contextName,
            discoveryBranchOpt,
        });
    }

    if (!planResult.success) return commandFailure(planResult.data);

    const authoringPackages = childAuthoringPackages ?? lumpAuthoringPackages({ localConfigFolderPath, lumpName });
    const data = { ...planResult.data, authoringPackages };
    const warnings = [...authoringVersionWarnings(authoringPackages), ...typesWarnings];
    const messages = input.options.json
        ? [`Plan for lump "${lumpName}" (${depth}).`, ...warnings]
        : [
              ...formatHumanPlan(data, input.options.todoOnly),
              ...authoringPackages.map(formatAuthoringPackageLine),
              ...warnings,
          ];

    return success({ messages, data });
};

export const command = {
    handlerMaker,
    name: 'lump-plan',
    description:
        'Preview lump config: validate hooks, list contexts, or dry-run the next tick (no pre-flight or agent execution)',
    inputSchema,
    defaultInjections: {
        projectRoot: process.cwd(),
        localConfigFolderPath,
        globalConfigFolderPath,
    },
} satisfies Command;
