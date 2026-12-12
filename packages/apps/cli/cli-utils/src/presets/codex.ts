import type { PresetExtraArgsVariables } from './extraArgs';
import type { OutputDetail } from '@lumpcode/cli-types';

export type CodexAgentPermissions = {
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  addDirs?: readonly string[];
};

export type CodexPresetLumpVariables = {
  model?: string;
  agentPermissions?: CodexAgentPermissions;
} & PresetExtraArgsVariables;

export type CodexPresetOptions = {
  permissions?: CodexAgentPermissions;
  outputDetail?: OutputDetail;
};
