export type RunLumpFailureReason =
    | 'aborted'
    | 'workflowThrew'
    | 'workflowNotPushed'
    | 'gitAddCommitFailed'
    | 'workspaceTeardownFailed';
