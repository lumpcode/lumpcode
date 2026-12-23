import type { Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { OnCloseHandler } from '../followupHost/close';
import type { FollowupRecord, FollowupRegistry } from '../followupRegistry';

export type CreateFollowupInputInput = {
  record: FollowupRecord;
  registry: FollowupRegistry;
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  /** The loaded lump config (`agent`, `writeTranscripts`, `verbose`). */
  jsConfig: LumpJsConfig;
  /** The lump's default command, preloaded from the discovery slot. */
  defaultCommandModule?: AgentCommandModule;
  logger: Logger;
  /** The host's abort signal: every `agent` / `shell` call stops with it. */
  signal: AbortSignal;
  /** The host's close-phase scope list: ephemeral agent scopes end when the followup closes. */
  scopeEnds: Array<() => unknown>;
  /** Starts the host's close sequence; called outside `lock()`'s async context. */
  scheduleClose: () => void;
  /** Transcript writer (`createLiveStepOutput`); undefined when `writeTranscripts` is false. */
  liveStepWrite?: (chunk: string) => void;
};

export type CreatedFollowupInput = {
  /** The `FollowupInput` handed to `followup`. */
  input: Record<string, unknown>;
  /** Marks the followup closed: new top-level `lock()` entries are refused. */
  markClosed(): void;
  /** Resolves once the active `lock()` sections and in-flight `agent` / `shell` calls ended. */
  drain(): Promise<void>;
  /** The `onClose` handlers, in registration order. */
  onClose: readonly OnCloseHandler[];
};

/** Builds the `FollowupInput` of one followup host. followup-api: implemented in the impl stage. */
export function createFollowupInput(_input: CreateFollowupInputInput): CreatedFollowupInput {
  throw new Error('createFollowupInput: not implemented');
}
