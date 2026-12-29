import { abstractionBacklog } from 'lumpcode';

import { backlogCommitMessage } from '../../helpers/commitMessages';
import { CLI_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

export default defineLump(abstractionBacklog({
    baseBranch: 'dev',
    configUrl: import.meta.url,
    maximumNumberOfConcurrentBranches: 1,
    verbose: true,
    keepHistory: true,
    discoveryBranch: 'dev',
    implValidateCommand: CLI_VALIDATE_COMMAND,
    commitMessage: backlogCommitMessage('refactor(cli)'),
}));
