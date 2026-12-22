import type { OutputDetail } from './OutputDetail';

/** Antigravity CLI (`agy`) flags and session permission rules the preset passes through. */
export type AntigravityAgentPermissions = {
    mode?: 'accept-edits' | 'auto' | 'plan';
    sandbox?: boolean;
    dangerouslySkipPermissions?: boolean;
    allow?: readonly string[];
    deny?: readonly string[];
    ask?: readonly string[];
    addDirs?: readonly string[];
    agent?: string;
    disableSlashCommands?: boolean;
};

export type AntigravityPresetOptions = {
    permissions?: AntigravityAgentPermissions;
    outputDetail?: OutputDetail;
};

export type ClaudeCodeAgentPermissions = {
    permissionMode?:
        | 'default'
        | 'acceptEdits'
        | 'plan'
        | 'auto'
        | 'dontAsk'
        | 'bypassPermissions';
    allowedTools?: readonly string[];
    disallowedTools?: readonly string[];
    bare?: boolean;
    addDirs?: readonly string[];
};

export type ClaudeCodePresetOptions = {
    permissions?: ClaudeCodeAgentPermissions;
    outputDetail?: OutputDetail;
};

export type CodexAgentPermissions = {
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    dangerouslyBypassApprovalsAndSandbox?: boolean;
    addDirs?: readonly string[];
};

export type CodexPresetOptions = {
    permissions?: CodexAgentPermissions;
    outputDetail?: OutputDetail;
};

export type CopilotAgentPermissions = {
    writablePaths?: readonly string[];
    denyShell?: readonly string[];
};

export type CopilotPresetOptions = {
    permissions?: CopilotAgentPermissions;
    outputDetail?: OutputDetail;
};

/** DeepSeek Harness (`dsh headless`) flags the preset passes through. */
export type DshAgentPermissions = {
    /** `--permission-mode <preset>`. Default `workspace-write`. */
    permissionMode?: string;
    /** `--approval-policy <policy>`. Default `never`. */
    approvalPolicy?: 'ask' | 'never';
    /** One `--add-dir <path>` per entry (absolute paths). */
    addDirs?: readonly string[];
};

export type DshPresetOptions = {
    permissions?: DshAgentPermissions;
    outputDetail?: OutputDetail;
};

/** Grok Build (`grok`) flags the preset passes through. */
export type GrokAgentPermissions = {
    /** `--sandbox <profile>`. */
    sandbox?: string;
    /** One `--allowedTools` per entry. */
    allowedTools?: readonly string[];
    /** One `--disallowedTools` per entry. */
    disallowedTools?: readonly string[];
};

export type GrokPresetOptions = {
    permissions?: GrokAgentPermissions;
    outputDetail?: OutputDetail;
};

export type OpenCodeAgentPermissions = {
    auto?: boolean;
    agent?: string;
};

export type OpenCodePresetOptions = {
    permissions?: OpenCodeAgentPermissions;
    outputDetail?: OutputDetail;
};

/** Built-in preset tag → the `options` its command reads. */
export type PresetOptionsByTag = {
    antigravity: AntigravityPresetOptions;
    'claude-code': ClaudeCodePresetOptions;
    codex: CodexPresetOptions;
    copilot: CopilotPresetOptions;
    'deepseek-harness': DshPresetOptions;
    grok: GrokPresetOptions;
    opencode: OpenCodePresetOptions;
};
