export type RunLumpFailureReason =
  | 'aborted'
  | 'prepareThrew'
  | 'workflowThrew'
  | 'gitDiscardFailed'
  | 'gitAddCommitFailed'
  | 'gitPushFailed'
  | 'workspaceTeardownFailed';
