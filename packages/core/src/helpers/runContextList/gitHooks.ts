import type {
  BranchName,
  CommitSha,
  Context,
  Failure,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  Logger,
  LumpVariables,
  Maybe,
  MaybePromise,
  ProjectRoot,
  RunLumpFailureData,
  SetupWorkspaceFn,
  Success,
  TeardownWorkspaceFn,
  WorkspacePath,
} from '../../types';
import type { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import type { GitDiscardFn } from '../../types/GitDiscardFn';
import {
  commitMessageIncludesMarker,
  failure,
  formatExecFailureMessage,
  isCommitSha,
  isWorkspacePath,
  success,
} from '../../utils';
import { appendCommitTrailer } from '../appendCommitTrailer';
import { execAsync } from '../execAsync';

export type GitHookExecOutcome =
  | { status: 'ok' }
  | { status: 'failed'; detail: string };

export async function readWorkspaceHeadSha(workspacePath: WorkspacePath): Promise<CommitSha | undefined> {
  const head = await execAsync('git rev-parse HEAD', { cwd: workspacePath });
  const trimmed = head.success ? head.data.stdout.trim() : '';
  return isCommitSha(trimmed) ? trimmed : undefined;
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
  fnsInput: Omit<GitAndWorkspaceFnsInput, 'workspacePath'>;
  projectRoot: ProjectRoot;
  logger: Logger;
}): Promise<Success<WorkspacePath> | Failure<RunLumpFailureData>> {
  const { setupWorkspaceFn, fnsInput, projectRoot, logger } = input;
  const { command: setupWorkspaceCommand, workspacePath, afterExec } =
    await setupWorkspaceFn(fnsInput);
  if (!isWorkspacePath(workspacePath)) {
    return failure({
      message: `Invalid workspacePath returned by setupWorkspaceFn: ${JSON.stringify(workspacePath)}`,
    });
  }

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
  headShaBeforeContext: CommitSha | undefined;
  workspacePath: WorkspacePath;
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
  baseBranch: BranchName;
  commitMessage?: string | undefined;
  workspacePath: WorkspacePath;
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
  const marker = gitCommitMessageFn({ context, lumpVariables, baseBranch });
  const base = input.commitMessage?.trim() || marker;
  const commitMessage = commitMessageIncludesMarker(base, marker)
    ? base
    : appendCommitTrailer({ message: base, trailer: marker });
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
  branchName: BranchName;
  workspacePath: WorkspacePath;
  logger: Logger;
}): Promise<Failure<RunLumpFailureData> | undefined> {
  const { gitPushFn, fnsInput, branchName, workspacePath, logger } = input;
  const pushExecLabel = `git push on branch ${branchName}`;
  const pushOutcome = await runGitResultHook({
    getResult: () => gitPushFn(fnsInput),
    cwd: workspacePath,
    logger,
    execLabel: pushExecLabel,
  });
  if (pushOutcome.status === 'failed') {
    const message = `Failed to ${pushExecLabel}: ${pushOutcome.detail}`;
    logger.error(message);
    return { success: false, data: { message, reason: 'gitPushFailed' } };
  }
  return undefined;
}

export async function teardownWorkspace(input: {
  teardownWorkspaceFn: TeardownWorkspaceFn;
  fnsInput: GitAndWorkspaceFnsInput;
  workspacePath: WorkspacePath;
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
