import type { PresetExtraArgsVariables } from './extraArgs';
import type { PresetSessionStepVariables } from './session';

export type CursorAgentPermissions = {
  cursorConfigDir?: string;
};

/** @deprecated The Cursor CLI is now Grok Build: use the `grok` preset and `GrokPresetLumpVariables`. Removed in 0.12.0. */
export type CursorPresetLumpVariables = {
  model?: string;
  agentPermissions?: CursorAgentPermissions;
} & PresetExtraArgsVariables;

/** @deprecated Use `GrokPresetStepVariables`. Removed in 0.12.0. */
export type CursorPresetStepVariables = CursorPresetLumpVariables &
  PresetSessionStepVariables;
