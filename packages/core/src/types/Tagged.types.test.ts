import { describe, expectTypeOf, it } from 'vitest';

import {
  isBranchName,
  isCommitSha,
  isContextName,
  isLumpName,
  isProjectRoot,
  isSessionId,
  isWorkspacePath,
} from '../utils';
import type { GitAndWorkspaceFnsInput } from './GitAndWorkspaceFnsInput';
import type {
  AgentCommandInput,
  BranchName,
  CommitSha,
  ContextName,
  ContextsInput,
  LumpName,
  ProjectRoot,
  SessionId,
  Tagged,
  WorkflowInput,
  WorkspacePath,
} from './index';

describe('Tagged domain primitive types', () => {
  it('assigns every tagged string to string, but rejects raw string and cross-tag swaps', () => {
    expectTypeOf<SessionId>().toExtend<string>();
    expectTypeOf<ProjectRoot>().toExtend<string>();
    expectTypeOf<WorkspacePath>().toExtend<string>();
    expectTypeOf<BranchName>().toExtend<string>();
    expectTypeOf<ContextName>().toExtend<string>();
    expectTypeOf<LumpName>().toExtend<string>();
    expectTypeOf<CommitSha>().toExtend<string>();

    expectTypeOf<string>().not.toExtend<SessionId>();
    expectTypeOf<string>().not.toExtend<ProjectRoot>();
    expectTypeOf<string>().not.toExtend<WorkspacePath>();
    expectTypeOf<string>().not.toExtend<BranchName>();
    expectTypeOf<string>().not.toExtend<ContextName>();
    expectTypeOf<string>().not.toExtend<LumpName>();
    expectTypeOf<string>().not.toExtend<CommitSha>();

    expectTypeOf<ProjectRoot>().not.toExtend<WorkspacePath>();
    expectTypeOf<WorkspacePath>().not.toExtend<ProjectRoot>();
    expectTypeOf<BranchName>().not.toExtend<SessionId>();
    expectTypeOf<ContextName>().not.toExtend<LumpName>();
    expectTypeOf<CommitSha>().not.toExtend<BranchName>();

    type CustomTag = Tagged<string, 'CustomTag'>;
    expectTypeOf<CustomTag>().not.toExtend<SessionId>();
  });

  it('narrows unknown values with type guards and threads tagged types through core contracts', () => {
    const raw: unknown = 'value';
    if (isSessionId(raw)) expectTypeOf(raw).toEqualTypeOf<SessionId>();
    if (isProjectRoot(raw)) expectTypeOf(raw).toEqualTypeOf<ProjectRoot>();
    if (isWorkspacePath(raw)) expectTypeOf(raw).toEqualTypeOf<WorkspacePath>();
    if (isBranchName(raw)) expectTypeOf(raw).toEqualTypeOf<BranchName>();
    if (isContextName(raw)) expectTypeOf(raw).toEqualTypeOf<ContextName>();
    if (isLumpName(raw)) expectTypeOf(raw).toEqualTypeOf<LumpName>();
    if (isCommitSha(raw)) expectTypeOf(raw).toEqualTypeOf<CommitSha>();

    expectTypeOf<WorkflowInput['projectRoot']>().toEqualTypeOf<ProjectRoot>();
    expectTypeOf<WorkflowInput['workspacePath']>().toEqualTypeOf<WorkspacePath>();
    expectTypeOf<AgentCommandInput['sessionId']>().toEqualTypeOf<SessionId>();
    expectTypeOf<AgentCommandInput['projectRoot']>().toEqualTypeOf<ProjectRoot>();
    expectTypeOf<AgentCommandInput['workspacePath']>().toEqualTypeOf<WorkspacePath>();
    expectTypeOf<ContextsInput['projectRoot']>().toEqualTypeOf<ProjectRoot>();
    expectTypeOf<ContextsInput['discoveryBranch']>().toEqualTypeOf<BranchName>();
    expectTypeOf<GitAndWorkspaceFnsInput['baseBranch']>().toEqualTypeOf<BranchName>();
    expectTypeOf<GitAndWorkspaceFnsInput['branchName']>().toEqualTypeOf<BranchName>();
    expectTypeOf<GitAndWorkspaceFnsInput['workspacePath']>().toEqualTypeOf<WorkspacePath>();
  });
});
