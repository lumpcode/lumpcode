import fs from 'node:fs/promises';
import path from 'node:path';

import { getContextStatus } from '@lumpcode/cli-utils';
import { pathExists } from '@lumpcode/core';
import { load as loadYaml } from 'js-yaml';

import { type BacklogPaths, listUmbrellaTicketNames } from '../../kit';
import type { BacklogItemResolution } from '../backlog';
import { parseFeatureStages, parseFeatureWorkflow, resolveTerminal } from './desc';
import {
  classifyDiscoveryScan,
  itemIsEligibleForDiscoveryScan,
  itemNameFromCampaignBranch,
} from './discovery';
import {
  DEFAULT_FEATURE_BACKLOG_WORKFLOW,
  type FeatureBacklogItem,
  type FeatureBacklogStage,
  type FeatureBacklogWorkflow,
  type FeatureBacklogWorkflowStage,
} from './types';

function featureItemContextBaseName(item: Pick<FeatureBacklogItem, 'name' | 'parentName'>): string {
  return item.parentName ? `${item.parentName}-${item.name}` : item.name;
}

function featureContextName(itemName: string, stage: FeatureBacklogStage): string {
  switch (stage) {
    case 'req':
      return `${itemName}_req`;
    case 'testPlan':
      return `${itemName}_testPlan`;
    case 'testImpl':
      return `${itemName}_testImpl`;
    case 'impl':
    case 'directImpl':
    case 'completion':
      return itemName;
    default: {
      const _exhaustive: never = stage;
      return _exhaustive;
    }
  }
}

async function resolveItemWorkflow(input: {
  item: FeatureBacklogItem;
  paths: BacklogPaths;
  projectRoot: string;
  stagesField: boolean;
}): Promise<FeatureBacklogWorkflow> {
  const { item, paths, projectRoot, stagesField } = input;
  if (item.workflow !== undefined) {
    return item.workflow;
  }
  if (item.parentName === undefined) {
    return DEFAULT_FEATURE_BACKLOG_WORKFLOW;
  }

  const parentDescPath = path.join(
    projectRoot,
    paths.backlogItemsDir,
    'todo',
    item.parentName,
    'desc.yml',
  );
  let rawText: string;
  try {
    rawText = await fs.readFile(parentDescPath, 'utf-8');
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      return DEFAULT_FEATURE_BACKLOG_WORKFLOW;
    }
    throw error;
  }

  const parsed = stagesField
    ? parseFeatureStages(item.parentName, loadYaml(rawText))
    : parseFeatureWorkflow(item.parentName, loadYaml(rawText));
  return parsed ?? DEFAULT_FEATURE_BACKLOG_WORKFLOW;
}

function artifactVariables(input: {
  stage: FeatureBacklogStage;
  workflow: FeatureBacklogWorkflow;
  reqFilePath: string;
  testPlanFilePath: string;
  hasReq: boolean;
  hasTestPlan: boolean;
  stagesField: boolean;
}): Record<string, string> {
  const joined = input.workflow.join(',');
  const variables: Record<string, string> = {
    WORKFLOW: joined,
  };
  if (input.stagesField) {
    variables.STAGES = joined;
  }
  if (input.hasReq || input.stage === 'req') {
    variables.REQ_FILE = input.reqFilePath;
  }
  if (input.hasTestPlan || input.stage === 'testPlan') {
    variables.TEST_PLAN_FILE = input.testPlanFilePath;
  }
  return variables;
}

type ResolveFeatureBacklogItemInput = {
  item: FeatureBacklogItem;
  paths: BacklogPaths;
  projectRoot: string;
  discoveryBranch: string;
  primaryDiscoveryBranch: string;
  itemDiscoveryBranchPrefix: string;
  /** When true, read `stages` from parent desc.yml and set the `STAGES` variable. */
  stagesField?: boolean;
};

/**
 * An umbrella with tickets resolves to its `completion` stage, depending on every ticket, but only
 * on its own campaign branch and while not completed. `undefined` when the item is no umbrella.
 */
async function resolveUmbrellaCompletion(
  input: ResolveFeatureBacklogItemInput,
): Promise<BacklogItemResolution<FeatureBacklogStage> | undefined> {
  const { item, paths, projectRoot, discoveryBranch, itemDiscoveryBranchPrefix } = input;
  if (item.parentName !== undefined) return undefined;
  const ticketNames = await listUmbrellaTicketNames({
    todoDir: path.join(projectRoot, paths.backlogItemsDir, 'todo'),
    parentName: item.name,
  });
  if (ticketNames.length === 0) return undefined;

  const onOwnCampaignBranch =
    classifyDiscoveryScan(discoveryBranch, input.primaryDiscoveryBranch, itemDiscoveryBranchPrefix) === 'itemCampaign'
    && itemNameFromCampaignBranch(discoveryBranch, itemDiscoveryBranchPrefix) === item.name;
  if (item.completedAt || !onOwnCampaignBranch) return { ignored: true };
  return {
    stage: 'completion',
    contextName: item.name,
    additionalDependsOnContexts: ticketNames.map((ticketName) => `${item.name}-${ticketName}`),
  };
}

/** Without `requirements.md`, only an agent-written `req` or a `directImpl` workflow with no test stage can run. */
function stageWithoutRequirements(workflow: FeatureBacklogWorkflow): FeatureBacklogStage | undefined {
  const wants = (stage: FeatureBacklogWorkflowStage) => workflow.includes(stage);
  if (wants('manualReq')) return undefined;
  if (wants('req')) return 'req';
  if (wants('testPlan') || wants('testImpl')) return undefined;
  return resolveTerminal(workflow) === 'directImpl' ? 'directImpl' : undefined;
}

/**
 * The first workflow stage whose artifact is still missing, or `undefined` while the item waits:
 * on manual requirements, on requirements a later stage needs, or on a pushed `testImpl` branch.
 */
async function nextFeatureStage(
  input: ResolveFeatureBacklogItemInput & {
    workflow: FeatureBacklogWorkflow;
    contextBaseName: string;
    hasReq: boolean;
    hasTestPlan: boolean;
  },
): Promise<FeatureBacklogStage | undefined> {
  const { workflow } = input;
  if (!input.hasReq) return stageWithoutRequirements(workflow);
  if (workflow.includes('testPlan') && !input.hasTestPlan) return 'testPlan';
  if (workflow.includes('testImpl')) {
    const testImplStatus = await getContextStatus({
      projectRoot: input.projectRoot,
      contextName: featureContextName(input.contextBaseName, 'testImpl'),
      lumpName: input.paths.lumpName,
      baseBranch: input.discoveryBranch,
    });
    if (testImplStatus === 'branchPushed') return undefined;
    if (testImplStatus !== 'finished') return 'testImpl';
  }
  return resolveTerminal(workflow);
}

export async function resolveFeatureBacklogItem(
  input: ResolveFeatureBacklogItemInput,
): Promise<BacklogItemResolution<FeatureBacklogStage>> {
  const umbrellaCompletion = await resolveUmbrellaCompletion(input);
  if (umbrellaCompletion !== undefined) return umbrellaCompletion;

  const { item, paths, projectRoot, stagesField = false } = input;
  const workflow = await resolveItemWorkflow({ item, paths, projectRoot, stagesField });
  const eligible = itemIsEligibleForDiscoveryScan({
    itemName: item.name,
    parentName: item.parentName,
    discoveryBranch: input.discoveryBranch,
    workflow,
    primaryDiscoveryBranch: input.primaryDiscoveryBranch,
    itemDiscoveryBranchPrefix: input.itemDiscoveryBranchPrefix,
  });
  if (item.manual === true || !!item.completedAt || !eligible) return { ignored: true };

  const itemDir = path.join(paths.backlogItemsDir, 'todo', item.todoRelativeDir);
  const reqFilePath = path.join(itemDir, 'requirements.md');
  const testPlanFilePath = path.join(itemDir, 'testPlan.md');
  const hasReq = await pathExists(path.join(projectRoot, reqFilePath));
  const hasTestPlan = await pathExists(path.join(projectRoot, testPlanFilePath));
  const contextBaseName = featureItemContextBaseName(item);

  const stage = await nextFeatureStage({ ...input, workflow, contextBaseName, hasReq, hasTestPlan });
  if (stage === undefined) return { ignored: true };
  return {
    stage,
    contextName: featureContextName(contextBaseName, stage),
    variables: artifactVariables({ stage, workflow, reqFilePath, testPlanFilePath, hasReq, hasTestPlan, stagesField }),
  };
}
