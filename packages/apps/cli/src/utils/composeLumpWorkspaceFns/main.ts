import type { BranchName, ContextResult, LumpVariables, SetupWorkspaceFn, TeardownWorkspaceFn, WorkspacePath } from '@lumpcode/core';
import { execAsync, isProjectRoot, isWorkspacePath } from '@lumpcode/core';

import type { PostSetupWorkspaceFnInput } from '../../types/PostSetupWorkspaceFnInput';
import type { PostTeardownWorkspaceFn } from '../../types/PostTeardownWorkspaceFn';

export type ComposeLumpWorkspaceFnsInput<V extends LumpVariables = LumpVariables> = {
  setupWorkspaceFn: SetupWorkspaceFn;
  teardownWorkspaceFn: TeardownWorkspaceFn;
  postTeardownWorkspaceFn?: PostTeardownWorkspaceFn<V>;
  executionWorkspacePath: string;
  projectRoot: string;
  lumpVariables: V;
};

export type ComposeLumpWorkspaceFnsOutput = {
  setupWorkspaceFn: SetupWorkspaceFn;
  teardownWorkspaceFn: TeardownWorkspaceFn;
};

function userCommandFromResult(result: { command?: string } | void): string | undefined {
  const command = result?.command;
  if (typeof command !== 'string' || !command.trim()) {
    return undefined;
  }
  return command;
}

export function composeLumpWorkspaceFns<V extends LumpVariables = LumpVariables>(
  input: ComposeLumpWorkspaceFnsInput<V>,
): ComposeLumpWorkspaceFnsOutput {
  const {
    setupWorkspaceFn: builtInSetup,
    teardownWorkspaceFn: builtInTeardown,
    postTeardownWorkspaceFn,
    executionWorkspacePath,
    projectRoot,
    lumpVariables,
  } = input;

  if (!postTeardownWorkspaceFn) {
    return {
      setupWorkspaceFn: builtInSetup,
      teardownWorkspaceFn: builtInTeardown,
    };
  }

  if (!isWorkspacePath(executionWorkspacePath)) {
    throw new Error(`Invalid executionWorkspacePath: ${JSON.stringify(executionWorkspacePath)}`);
  }
  if (!isProjectRoot(projectRoot)) {
    throw new Error(`Invalid projectRoot: ${JSON.stringify(projectRoot)}`);
  }

  const hookBag = (
    workspacePath: WorkspacePath,
    base: {
      baseBranch: BranchName;
      branchName: BranchName;
      contextList: PostSetupWorkspaceFnInput['contextList'];
      contextResults?: ContextResult[];
    },
  ): PostSetupWorkspaceFnInput<V> => ({
    baseBranch: base.baseBranch,
    branchName: base.branchName,
    contextList: base.contextList,
    contextResults: base.contextResults ?? [],
    workspacePath,
    executionWorkspacePath,
    projectRoot,
    lumpVariables,
  });

  const teardownWorkspaceFn: TeardownWorkspaceFn = async (teardownInput) => {
    const hookResult = await postTeardownWorkspaceFn(hookBag(teardownInput.workspacePath, teardownInput));
    const userCommand = userCommandFromResult(hookResult);

    let userFailure: Error | undefined;
    if (userCommand) {
      const execResult = await execAsync(userCommand, { cwd: teardownInput.workspacePath });
      if (!execResult.success) {
        userFailure = new Error(execResult.data.message);
      }
    }

    const builtInCommand = await builtInTeardown(teardownInput);
    if (userFailure) {
      throw userFailure;
    }
    return builtInCommand;
  };

  // Workspace preparation is `once` in the workflow: setup stays the built-in one.
  return { setupWorkspaceFn: builtInSetup, teardownWorkspaceFn };
}
