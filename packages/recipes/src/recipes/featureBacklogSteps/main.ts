import type { LumpJsConfig, LumpVariables, StepVariables } from '@lumpcode/cli-utils';

import {
    projectRootFromConfigUrl,
    requireArtifactStep,
    resolveBacklogPaths,
    resolveImplValidateCommand,
    retryUntilGreenSteps,
} from '../../kit';
import type { BaseBacklogItem } from '../../types';
import { defineRecipe } from '../../types';
import { backlogSteps } from '../backlogSteps';
import { parseFeatureBacklogFolderItem } from '../featureBacklog/item';
import {
    defaultDirectImplPrompt,
    defaultImplPrompt,
    defaultReqFixPrompt,
    defaultReqPrompt,
    defaultTestImplPrompt,
    defaultTestPlanFixPrompt,
    defaultTestPlanPrompt,
} from '../featureBacklog/defaultPrompts';
import { resolveFeatureBacklogDiscoveryOptions } from '../featureBacklog/discovery';
import { resolveFeatureBacklogItem } from '../featureBacklog/resolve';
import type { FeatureBacklogItem, FeatureBacklogStepsOptions } from '../featureBacklog/types';

export const featureBacklogSteps = defineRecipe(function featureBacklogSteps<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
>(options: FeatureBacklogStepsOptions<V, SV>): LumpJsConfig<V, SV> {
    const {
        configUrl,
        implValidateCommand,
        backlogItemsDir,
        primaryDiscoveryBranch,
        itemDiscoveryBranchPrefix,
        promptFns,
        ...rest
    } = options;

    const discovery = resolveFeatureBacklogDiscoveryOptions({
        primaryDiscoveryBranch,
        itemDiscoveryBranchPrefix,
    });
    const projectRoot = projectRootFromConfigUrl(configUrl);
    const backlogPaths = resolveBacklogPaths(configUrl, { backlogItemsDir });
    const runImplValidation = resolveImplValidateCommand<V, SV>(
        implValidateCommand ??
            'echo "No implementation validation command provided. I say, trust but verify, but well..."',
    );

    return backlogSteps<FeatureBacklogItem, V, SV>({
        configUrl,
        backlogItemsDir,
        includeUmbrellaParents: true,
        ...rest,
        discoveryBranches: [
            discovery.primaryDiscoveryBranch,
            `${discovery.itemDiscoveryBranchPrefix}/*`,
        ],
        parseItem(baseItem: BaseBacklogItem, folderName, raw) {
            return parseFeatureBacklogFolderItem({
                baseItem,
                folderName,
                raw,
                projectRoot,
                backlogItemsDir: backlogPaths.backlogItemsDir,
                field: 'workflow',
            });
        },
        async resolveItem({ item, paths, discoveryBranch }) {
            return resolveFeatureBacklogItem({
                item,
                paths,
                projectRoot,
                discoveryBranch,
                primaryDiscoveryBranch: discovery.primaryDiscoveryBranch,
                itemDiscoveryBranchPrefix: discovery.itemDiscoveryBranchPrefix,
            });
        },
        stages: {
            req: {
                completion: 'keepPending',
                steps: retryUntilGreenSteps<V, SV>({
                    steps: [{ promptFn: promptFns?.req ?? defaultReqPrompt }],
                    validationCommandFn: requireArtifactStep<V, SV>('REQ_FILE'),
                    fixSteps: ({ prevValidateCommandResult }) => [
                        { promptFn: defaultReqFixPrompt(prevValidateCommandResult) },
                    ],
                }),
            },
            testPlan: {
                completion: 'keepPending',
                steps: retryUntilGreenSteps<V, SV>({
                    steps: [{ promptFn: promptFns?.testPlan ?? defaultTestPlanPrompt }],
                    validationCommandFn: requireArtifactStep<V, SV>('TEST_PLAN_FILE'),
                    fixSteps: ({ prevValidateCommandResult }) => [
                        { promptFn: defaultTestPlanFixPrompt(prevValidateCommandResult) },
                    ],
                }),
            },
            testImpl: {
                completion: 'keepPending',
                steps: [{ promptFn: promptFns?.testImpl ?? defaultTestImplPrompt }],
            },
            impl: {
                completion: 'moveToDone',
                steps: retryUntilGreenSteps<V, SV>({
                    steps: [{ promptFn: promptFns?.impl ?? defaultImplPrompt }],
                    validationCommandFn: runImplValidation,
                }),
            },
            directImpl: {
                completion: 'moveToDone',
                steps: retryUntilGreenSteps<V, SV>({
                    steps: [{ promptFn: promptFns?.directImpl ?? defaultDirectImplPrompt }],
                    validationCommandFn: runImplValidation,
                }),
            },
            completion: {
                completion: 'moveToDone',
                steps: [],
            },
        },
    });
});