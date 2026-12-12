import type { PresetExtraArgsVariables } from './extraArgs';
import type { OutputDetail } from '@lumpcode/cli-types';

export type CursorAgentPermissions = {
  cursorConfigDir?: string;
};

export type CursorPresetLumpVariables = {
  model?: string;
  agentPermissions?: CursorAgentPermissions;
} & PresetExtraArgsVariables;

export type CursorPresetOptions = {
  permissions?: CursorAgentPermissions;
  outputDetail?: OutputDetail;
};
