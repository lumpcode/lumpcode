const DEFAULT_PERMISSION_MODE = 'workspace-write';
const DEFAULT_APPROVAL_POLICY = 'never';
const APPROVAL_POLICIES = new Set(['ask', 'never']);

/**
 * dsh headless flags from `agentPermissions`. Defaults are always passed, so the user's dsh
 * profile or `DSH_PERMISSION_MODE` does not change an unattended run.
 */
export function resolveDshArgs({ agentPermissions = {} } = {}) {
    const permissions = agentPermissions && typeof agentPermissions === 'object' ? agentPermissions : {};
    const permissionMode =
        typeof permissions.permissionMode === 'string' && permissions.permissionMode.trim().length > 0
            ? permissions.permissionMode
            : DEFAULT_PERMISSION_MODE;
    const approvalPolicy = APPROVAL_POLICIES.has(permissions.approvalPolicy)
        ? permissions.approvalPolicy
        : DEFAULT_APPROVAL_POLICY;
    const args = ['--permission-mode', permissionMode, '--approval-policy', approvalPolicy];
    if (Array.isArray(permissions.addDirs)) {
        for (const dir of permissions.addDirs) {
            if (typeof dir === 'string' && dir.length > 0) args.push('--add-dir', dir);
        }
    }
    return args;
}
