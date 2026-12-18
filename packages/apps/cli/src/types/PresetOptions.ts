import type { OutputDetail } from './OutputDetail';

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

export type CursorAgentPermissions = {
    cursorConfigDir?: string;
};

export type CursorPresetOptions = {
    permissions?: CursorAgentPermissions;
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
    'claude-code': ClaudeCodePresetOptions;
    codex: CodexPresetOptions;
    copilot: CopilotPresetOptions;
    cursor: CursorPresetOptions;
    grok: GrokPresetOptions;
    opencode: OpenCodePresetOptions;
};
