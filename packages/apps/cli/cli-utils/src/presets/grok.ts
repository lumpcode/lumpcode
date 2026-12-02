import type { PresetExtraArgsVariables } from './extraArgs';
import type { PresetSessionStepVariables } from './session';

/** Grok Build (`grok`) flags the preset passes through. */
export type GrokAgentPermissions = {
  /** `--sandbox <profile>`. */
  sandbox?: string;
  /** One `--allowedTools` per entry. */
  allowedTools?: readonly string[];
  /** One `--disallowedTools` per entry. */
  disallowedTools?: readonly string[];
};

export type GrokPresetLumpVariables = {
  /** `--model`. Omitted: Grok Build's default model. */
  model?: string;
  agentPermissions?: GrokAgentPermissions;
} & PresetExtraArgsVariables;

export type GrokPresetStepVariables = GrokPresetLumpVariables &
  PresetSessionStepVariables;
