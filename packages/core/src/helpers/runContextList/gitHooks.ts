import type {
  Context,
  Failure,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  Logger,
  LumpVariables,
  Maybe,
  MaybePromise,
  RunLumpFailureData,
  SetupWorkspaceFn,
  Success,
  TeardownWorkspaceFn,
} from '../../types';
import type { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import type { GitDiscardFn } from '../../types/GitDiscardFn';
import { failure, formatExecFailureMessage, success } from '../../utils';
import { execAsync } from '../execAsync';

export type GitHookExecOutcome =
  | { status: 'ok' }
  | { status: 'failed'; detail: string };

export async function readWorkspaceHeadSha(workspacePath: string): Promise<string | undefined> {
  const head = await execAsync('git rev-parse HEAD', { cwd: workspacePath });
  return head.success ? head.data.stdout.trim() || undefined : undefined;
}

export async function runGitResultHook(input: {
  getResult: () => MaybePromise<Success<Maybe<string>> | Failure<string>>;
  cwd: string;
  logger: Logger;
  execLabel: string;
}): Promise<GitHookExecOutcome> {
  const { getResult, cwd, logger, execLabel } = input;
  try {
    const result = await getResult();
    if (!result.success) {
      return { status: 'failed', detail: result.data };
    }
    const command = result.data;
    if (command == null) {
      return { status: 'ok' };
    }
    if (command === '') {
      return { status: 'failed', detail: 'empty command string' };
    }
    const execResult = await execAsync(command, { cwd });
    logger.verbose(`${execLabel} ${JSON.stringify(execResult)}`);
    if (!execResult.success) {
      return { status: 'failed', detail: execResult.data.message };
    }
    return { status: 'ok' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'failed', detail: message };
  }
}

export async function setupWorkspace(input: {
  setupWorkspaceFn: SetupWorkspaceFn;
  fnsInput: GitAndWorkspaceFnsInput;
  projectRoot: string;
  logger: Logger;
}): Promise<Success<string> | Failure<RunLumpFailureData>> {
  const { setupWorkspaceFn, fnsInput, projectRoot, logger } = input;
  const { command: setupWorkspaceCommand, workspacePath, afterExec } =
    await setupWorkspaceFn(fnsInput);

  logger.verbose(`setupWorkspaceCommand ${setupWorkspaceCommand}`);
  logger.verbose(`workspacePath ${workspacePath}`);

  if (setupWorkspaceCommand) {
    const setupWorkspaceCommandExec = await execAsync(setupWorkspaceCommand, {
      cwd: projectRoot,
    });
    logger.verbose(`setupWorkspaceCommandExec ${JSON.stringify(setupWorkspaceCommandExec)}`);
    if (!setupWorkspaceCommandExec.success) {
      return failure({
        message: `Failed to setup the workspace: ${setupWorkspaceCommandExec.data.message}`,
      });
    }

    if (afterExec) {
      await afterExec({ workspacePath });
    }
  }

  const gitStatusCommand = await execAsync('git status', { cwd: workspacePath });
  logger.verbose(`gitStatusCommand ${JSON.stringify(gitStatusCommand.data)}`);

  return success(workspacePath);
}

export async function discardContextChanges(input: {
  gitDiscardFn: GitDiscardFn;
  fnsInput: GitAndWorkspaceFnsInput;
  context: Context;
  headShaBeforeContext: string | undefined;
  workspacePath: string;
  logger: Logger;
}): Promise<Failure<RunLumpFailureData> | undefined> {
  const { gitDiscardFn, fnsInput, context, headShaBeforeContext, workspacePath, logger } = input;
  const discardOutcome = await runGitResultHook({
    getResult: () => gitDiscardFn({
      ...fnsInput,
      context,
      ...(headShaBeforeContext ? { headBeforeContext: headShaBeforeContext } : {}),
    }),
    cwd: workspacePath,
    logger,
    execLabel: `git discard for context ${context.name}`,
  });
  if (discardOutcome.status === 'failed') {
    const message =
      `Failed to discard the changes of context ${context.name}: ${discardOutcome.detail}`;
    logger.error(message);
    return { success: false, data: { message, reason: 'gitDiscardFailed' } };
  }
  return undefined;
}

export async function commitContextChanges<V extends LumpVariables>(input: {
  gitAddCommitFn: GitAddCommitFn;
  gitCommitMessageFn: GitCommitMessageFn<V>;
  fnsInput: GitAndWorkspaceFnsInput;
  context: Context;
  lumpVariables: V;
  baseBranch: string;
  workspacePath: string;
  logger: Logger;
}): Promise<Failure<RunLumpFailureData> | undefined> {
  const {
    gitAddCommitFn,
    gitCommitMessageFn,
    fnsInput,
    context,
    lumpVariables,
    baseBranch,
    workspacePath,
    logger,
  } = input;
  const commitMessage = gitCommitMessageFn({ context, lumpVariables, baseBranch });
  const addCommitOutcome = await runGitResultHook({
    getResult: () =>
      gitAddCommitFn({
        ...fnsInput,
        context,
        commitMessage,
      }),
    cwd: workspacePath,
    logger,
    execLabel: `git add+commit for context ${context.name}`,
  });
  if (addCommitOutcome.status === 'failed') {
    const message =
      `Failed to add and commit for context ${context.name}: ${addCommitOutcome.detail}`;
    logger.error(message);
    return { success: false, data: { message, reason: 'gitAddCommitFailed' } };
  }
  return undefined;
}

export async function pushBranchChanges(input: {
  gitPushFn: GitPushFn;
  fnsInput: GitAndWorkspaceFnsInput;
  branchName: string;
  workspacePath: string;
  logger: Logger;
}): Promise<void> {
  const { gitPushFn, fnsInput, branchName, workspacePath, logger } = input;
  const pushExecLabel = `git push on branch ${branchName}`;
  const pushOutcome = await runGitResultHook({
    getResult: () => gitPushFn(fnsInput),
    cwd: workspacePath,
    logger,
    execLabel: pushExecLabel,
  });
  if (pushOutcome.status === 'failed') {
    logger.error(`Failed to ${pushExecLabel}: ${pushOutcome.detail}`);
  }
}

export async function teardownWorkspace(input: {
  teardownWorkspaceFn: TeardownWorkspaceFn;
  fnsInput: GitAndWorkspaceFnsInput;
  workspacePath: string;
  logger: Logger;
  existingFailure: Failure<RunLumpFailureData> | undefined;
}): Promise<Failure<RunLumpFailureData> | undefined> {
  const { teardownWorkspaceFn, fnsInput, workspacePath, logger, existingFailure } = input;
  const teardownWorkspaceCommand = await teardownWorkspaceFn(fnsInput);
  logger.verbose(`teardownWorkspaceCommand ${teardownWorkspaceCommand}`);
  if (!teardownWorkspaceCommand) return existingFailure;

  const teardownWorkspaceCommandExec = await execAsync(teardownWorkspaceCommand, { cwd: workspacePath });
  logger.verbose(`teardownWorkspaceCommandExec ${JSON.stringify(teardownWorkspaceCommandExec)}`);
  if (teardownWorkspaceCommandExec.success) return existingFailure;

  if (existingFailure) {
    logger.error(formatExecFailureMessage({
      label: 'teardown workspace',
      failure: teardownWorkspaceCommandExec,
    }));
    return existingFailure;
  }

  return {
    success: false,
    data: {
      message: `Failed to teardown the workspace: ${teardownWorkspaceCommandExec.data.message}`,
      reason: 'workspaceTeardownFailed',
    },
  };
}
