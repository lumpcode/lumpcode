import type { PresetExtraArgsVariables } from './extraArgs';
import type { OutputDetail } from '@lumpcode/cli-types';

export type CopilotAgentPermissions = {
  writablePaths?: readonly string[];
  denyShell?: readonly string[];
};

export type CopilotPresetLumpVariables = {
  model?: string;
  agentPermissions?: CopilotAgentPermissions;
} & PresetExtraArgsVariables;

export type CopilotPresetOptions = {
  permissions?: CopilotAgentPermissions;
  outputDetail?: OutputDetail;
};
