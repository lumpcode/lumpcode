import { failure, success } from '@lumpcode/core';
import * as z from 'zod';

import { globalConfigFolderPath, localConfigFolderPath } from '../../constants';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { commandFailure } from '../../utils/commandFailure';
import { createCliLogger } from '../../utils/createCliLogger';
import {
  type AuthoringPackageEntry,
  authoringVersionWarnings,
  formatAuthoringPackageLine,
  lumpAuthoringPackages,
} from '../../utils/lumpAuthoringPackages';
import {
  type LumpPlanDepth,
  planLumpFromJsConfig,
  type PlanLumpOutput,
} from '../../utils/planLumpFromJsConfig';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { resolvePrimaryBranch } from '../../utils/resolvePrimaryBranches';
import { type BranchInspectionRunner, inspectLumpOnDiscoveryBranch } from '../../utils/spawnBranchDiscovery';
import { validateLumpcodeProjectRoot } from '../../utils/validateLumpcodeProjectRoot';
import { writeAuthoringTypes } from '../../utils/writeAuthoringTypes';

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

function formatAgentLine(agent: NonNullable<PlanLumpOutput['agent']>): string {
  const command = agent.module ? 'imported module' : agent.command ?? 'no default command';
  const model = agent.model !== undefined ? ` (model ${agent.model})` : '';
  return `agent: ${command}${model}`;
}

function formatNextBatchLines(plan: NonNullable<PlanLumpOutput['plan']>): string[] {
  if (plan.skipped) return [`plan: skipped (${plan.skipped.reason})`, `  ${plan.skipped.reasonDetail}`];
  const contextNames = plan.contextNames ?? [];
  if (contextNames.length === 0) return ['plan: no todo contexts'];
  return [
    `plan branch: ${plan.branchName ?? '(none)'}`,
    `plan batch contexts: ${contextNames.join(', ')}`,
    ...(plan.setupWorkspaceCommand ? ['setupWorkspaceCommand:', `  ${plan.setupWorkspaceCommand}`] : []),
    ...(plan.teardownWorkspaceCommand ? [`teardownWorkspaceCommand: ${plan.teardownWorkspaceCommand}`] : []),
  ];
}

function formatHumanPlan(data: PlanLumpOutput, todoOnly?: boolean): string[] {
  return [
    `Lump "${data.lumpName}" is valid.`,
    ...(data.warnings ?? []),
    `discoveryBranch: ${data.discoveryBranch}`,
    `baseBranch: ${data.baseBranch}`,
    `executionWorkspacePath: ${data.executionWorkspacePath}`,
    `disabled: ${data.disabled}`,
    ...(data.agent !== undefined ? [formatAgentLine(data.agent)] : []),
    ...(data.followup ? ['followup: yes'] : []),
    ...(data.contexts ? [`contexts (${data.contexts.length}):`, ...data.contexts.map((ctx) => `  - ${ctx.name}`)] : []),
    ...(todoOnly && data.todoContextNames?.length ? [`todoOnly filter: ${data.todoContextNames.join(', ')}`] : []),
    ...(data.plan ? formatNextBatchLines(data.plan) : []),
  ];
}

type PlanRequest = {
  injections: Injections;
  input: Input;
  depth: LumpPlanDepth;
  contextName: string | undefined;
  discoveryBranchOpt: string | undefined;
};

/** Dedicated mode: a child loads the config on the discovery branch, so it reports which authoring packages it imported. */
async function planOnDiscoveryBranch(request: PlanRequest, localConfig: ResolvedProjectLocalConfig) {
  const { injections, input, depth, contextName, discoveryBranchOpt } = request;
  let primaryBranch: string;
  try {
    primaryBranch = resolvePrimaryBranch(localConfig);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const inspected = await inspectLumpOnDiscoveryBranch({
    ...(injections.runBranchInspection ? { runner: injections.runBranchInspection } : {}),
    projectRoot: injections.projectRoot,
    globalConfigFolderPath: injections.globalConfigFolderPath,
    logger: createCliLogger({ json: !!input.options.json }),
    primaryBranch,
    ...(discoveryBranchOpt !== undefined ? { discoveryBranchOpt } : {}),
    lumpName: input.arguments.lumpName,
    read: {
      kind: 'plan',
      depth,
      ...(input.options.todoOnly !== undefined ? { todoOnly: input.options.todoOnly } : {}),
      ...(contextName !== undefined ? { contextName } : {}),
    },
  });
  if (!inspected.success) return inspected;
  return success({ plan: inspected.data.plan as PlanLumpOutput, authoringPackages: inspected.data.authoringPackages ?? [] });
}

async function planInProcess(request: PlanRequest) {
  const { injections, input, depth, contextName, discoveryBranchOpt } = request;
  const { lumpName } = input.arguments;
  const planned = await planLumpFromJsConfig({
    lumpName,
    localConfigFolderPath: injections.localConfigFolderPath,
    globalConfigFolderPath: injections.globalConfigFolderPath,
    projectRoot: injections.projectRoot,
    depth,
    todoOnly: input.options.todoOnly,
    contextName,
    discoveryBranchOpt,
  });
  if (!planned.success) return planned;
  return success({
    plan: planned.data,
    authoringPackages: lumpAuthoringPackages({ localConfigFolderPath: injections.localConfigFolderPath, lumpName }),
  });
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath } = injections;
  const lumpName = input.arguments.lumpName;
  const depth = resolveDepth(input.options);

  const validationResult = await validateLumpcodeProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);

  const typesResult = await writeAuthoringTypes({ projectRoot, into: 'exclude' });
  const typesWarnings = typesResult.success ? [] : [`Editor types not written: ${typesResult.data}`];

  const configResult = await readProjectLocalConfig({ localConfigFolderPath });
  if (!configResult.success) return commandFailure(configResult.data);

  const request: PlanRequest = {
    injections,
    input,
    depth,
    contextName: input.options.contextName?.trim() || undefined,
    discoveryBranchOpt: input.options.discoveryBranch?.trim() || undefined,
  };
  const planned = configResult.data.mode === 'dedicated'
    ? await planOnDiscoveryBranch(request, configResult.data)
    : await planInProcess(request);
  if (!planned.success) return commandFailure(planned.data);

  const { authoringPackages } = planned.data;
  const data = { ...planned.data.plan, authoringPackages };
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
