import {
    type LumpVariables,
    featureBacklog,
} from 'lumpcode';

import { backlogCommitMessage } from '../../helpers/commitMessages';
import { learningsPrompts } from '../../helpers/learningsPrompts';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

export default defineLump(featureBacklog<
    LumpVariables
>({
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    implValidateCommand: ALL_UNITS_VALIDATE_COMMAND,
    prompts: learningsPrompts(),
    commitMessage: backlogCommitMessage('fix'),
}));
