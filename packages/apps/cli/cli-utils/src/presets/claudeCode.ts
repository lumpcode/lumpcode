import type { PresetExtraArgsVariables } from './extraArgs';
import type { OutputDetail } from '@lumpcode/cli-types';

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

export type ClaudeCodePresetLumpVariables = {
  model?: string;
  agentPermissions?: ClaudeCodeAgentPermissions;
} & PresetExtraArgsVariables;

export type ClaudeCodePresetOptions = {
  permissions?: ClaudeCodeAgentPermissions;
  outputDetail?: OutputDetail;
};
