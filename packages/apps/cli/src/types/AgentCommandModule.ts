import type { AgentCommandFn, ExtractAnswerFn, JsonObject, LumpVariables, SessionId, WorkspacePath } from '@lumpcode/core';

import type { PresentOutputFnFactory } from './PresentOutputFn';

/** One session of a command module, as its `sessionExists` / `deleteSession` receive it. */
export type SessionRefInput = {
  sessionId: SessionId;
  /** The workspace the session was created in (agents store sessions per cwd). */
  workspacePath: WorkspacePath;
};

/** An agent adapter: a preset or a `.lumpcode/commands/<name>` module. `Options` types `options` per call. */
export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
  command: AgentCommandFn<Options>;
  /** Creates a new agent session and returns its id. Absent: the runtime uses a UUID. */
  createSession?: (input: {
    lumpVariables: LumpVariables;
    model?: string;
    workspacePath: WorkspacePath;
  }) => Promise<string>;
  /** True only when the session can be resumed. Absent: never resumed. */
  sessionExists?: (input: SessionRefInput) => Promise<boolean>;
  /** Deletes the agent's own data for the session; an unknown id resolves. Absent: data left, logged. */
  deleteSession?: (input: SessionRefInput) => Promise<void>;
  /** Factory so parallel lump lines do not share a parse buffer. */
  presentOutput?: PresentOutputFnFactory<Options>;
  /** Final assistant answer of a succeeded prompt, for `AgentResult.output`. Absent or undefined: raw output. */
  extractAnswer?: ExtractAnswerFn;
}
