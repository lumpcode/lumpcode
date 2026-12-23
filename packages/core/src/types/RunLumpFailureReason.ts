export type RunLumpFailureReason =
  | 'aborted'
  | 'workflowThrew'
  | 'gitDiscardFailed'
  | 'gitAddCommitFailed'
  | 'gitPushFailed'
  | 'workspaceTeardownFailed';
