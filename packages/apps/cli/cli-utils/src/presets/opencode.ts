import type { PresetExtraArgsVariables } from './extraArgs';
import type { OutputDetail } from '@lumpcode/cli-types';

export type OpenCodeAgentPermissions = {
  auto?: boolean;
  agent?: string;
};

export type OpenCodePresetLumpVariables = {
  model?: string;
  agentPermissions?: OpenCodeAgentPermissions;
} & PresetExtraArgsVariables;

export type OpenCodePresetOptions = {
  permissions?: OpenCodeAgentPermissions;
  outputDetail?: OutputDetail;
};
