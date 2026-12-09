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
            .describe('With --contexts, --prompts, or --plan: only contexts run would pick next'),
        prompts: z
            .boolean()
            .optional()
            .describe('Include per-context prompt text and agent command preview (may run user hooks)'),
        plan: z
            .boolean()
            .optional()
            .describe('Full dry-run: branch, workspace git commands, batch, and skip reasons'),
        contextName: z
            .string()
            .optional()
            .describe('Scope contexts, prompts, and plan to a single context name'),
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
}

function resolveDepth(options: Input['options']): LumpPlanDepth {
    if (options.plan) return 'plan';
    if (options.prompts) return 'prompts';
    if (options.contexts) return 'contexts';
    return 'validate';
}

function formatHumanPlan(data: PlanLumpOutput, todoOnly?: boolean): string[] {
    const lines: string[] = [
        `Lump "${data.lumpName}" is valid.`,
    ];
    if (data.run === 'workflow') {
        lines.push('run: workflow');
    }
    for (const warning of data.warnings ?? []) {
        lines.push(warning);
    }
    lines.push(
        `discoveryBranch: ${data.discoveryBranch}`,
        `baseBranch: ${data.baseBranch}`,
        `executionWorkspacePath: ${data.executionWorkspacePath}`,
        `disabled: ${data.disabled}`,
    );

    if (data.contexts) {
        lines.push(`contexts (${data.contexts.length}):`);
        for (const ctx of data.contexts) {
            lines.push(`  - ${ctx.name}`);
        }
    }

    if (todoOnly && data.todoContextNames?.length) {
        lines.push(`todoOnly filter: ${data.todoContextNames.join(', ')}`);
    }

    if (data.promptsByContext) {
        for (const [name, steps] of Object.entries(data.promptsByContext)) {
            lines.push(`prompts for "${name}" (${steps.length} step(s)):`);
            for (const step of steps) {
                const promptPreview = step.prompt && step.prompt.length > 0
                    ? `${step.prompt.slice(0, 80)}${step.prompt.length > 80 ? '…' : ''}`
                    : '(no prompt)';
                lines.push(`  [${JSON.stringify(step.stepIndex)}] ${promptPreview}`);
                if (step.command) {
                    lines.push(`    → ${step.command.executable} ${step.command.args.join(' ')}`);
                    if (step.command.env != null && Object.keys(step.command.env).length > 0) {
                        lines.push(`    env: ${JSON.stringify(step.command.env)}`);
                    }
                } else {
                    lines.push('    → (command skipped)');
                }
            }
        }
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

    const planResult = await planLumpFromJsConfig({
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        projectRoot,
        depth,
        todoOnly: input.options.todoOnly,
        contextName: input.options.contextName?.trim() || undefined,
        discoveryBranchOpt: input.options.discoveryBranch?.trim() || undefined,
    });

    if (!planResult.success) return commandFailure(planResult.data);

    const authoringPackages = lumpAuthoringPackages({ localConfigFolderPath, lumpName });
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
        'Preview lump config: validate hooks, list contexts, show prompts, or dry-run the next tick (no pre-flight or agent execution)',
    inputSchema,
    defaultInjections: {
        projectRoot: process.cwd(),
        localConfigFolderPath,
        globalConfigFolderPath,
    },
} satisfies Command;
