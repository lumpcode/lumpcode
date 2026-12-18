export type RunLumpFailureReason =
    | 'aborted'
    | 'workflowThrew'
    | 'gitDiscardFailed'
    | 'gitAddCommitFailed'
    | 'workspaceTeardownFailed';
