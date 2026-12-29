import {
    type LumpVariables,
    featureBacklog,
} from 'lumpcode';

import { backlogCommitMessage } from '../../helpers/commitMessages';
import { learningsPrompts } from '../../helpers/learningsPrompts';
import { defineLump } from '../../templates/main';

export default defineLump(featureBacklog<
    LumpVariables
>({
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    implValidateCommand: [
        'npm run build',
        'npm run check-types',
        'npm run lint',
        'npm run test -w=@lumpcode/cli',
    ].join(' && '),
    prompts: learningsPrompts(),
    commitMessage: backlogCommitMessage('refactor'),
}));
