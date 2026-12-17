import { describe, expectTypeOf, it } from 'vitest';

import type { FilePath } from '@lumpcode/cli-utils';
import type { Context, LumpVariables, WorkflowFn } from '@lumpcode/core';

import {
    abstractionBacklog,
    abstractionFinder,
    backlog,
    featureBacklog,
    type FeatureBacklogPromptInput,
} from './index';

describe('workflow recipe types', () => {
    it('workflow recipes take workflow options and reject steps options', () => {
        const configUrl = import.meta.url;

        function unused() {
            // @ts-expect-error workflow featureBacklog does not accept promptFns
            featureBacklog({ configUrl, promptFns: {} });

            backlog({
                configUrl,
                stages: {
                    // @ts-expect-error workflow backlog stages do not accept steps
                    ship: { completion: 'keepPending', steps: [] },
                },
                resolveItem: () => ({ stage: 'ship' }),
            });

            // @ts-expect-error workflow abstractionFinder does not accept steps
            abstractionFinder({ configUrl, backlogItemsDir: 'items', steps: [] });

            // @ts-expect-error workflow abstractionBacklog does not accept implSteps
            abstractionBacklog({ configUrl, implSteps: [] });

            expectTypeOf(featureBacklog({
                configUrl,
                maxAttempts: 2,
                implValidateCommand: { executable: 'npm', args: ['test'] },
                prompts: {
                    impl: ({ context, lumpVariables }) => {
                        expectTypeOf(context).toEqualTypeOf<Context>();
                        expectTypeOf(lumpVariables).toEqualTypeOf<LumpVariables>();
                        return 'implement';
                    },
                },
            // removed-fields impl: WorkflowFn alone once FilePath leaves cli-utils (kept so check-types passes until then).
            }).workflow).toEqualTypeOf<FilePath | WorkflowFn>();

            const promptInput = null as unknown as FeatureBacklogPromptInput;
            expectTypeOf(promptInput).toEqualTypeOf<{ context: Context; lumpVariables: LumpVariables }>();
        }

        void unused;
    });
});
