import type { AgentCommandFn, JsonObject, LumpVariables, SessionId, SetupFn, TeardownFn } from "@lumpcode/core";

import type { PresentOutputFnFactory } from "./PresentOutputFn";

/** An agent adapter: a preset or a `.lumpcode/commands/<name>` module. `Options` types `options` per call. */
export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
    command: AgentCommandFn<Options>;
    /** Creates a new agent session and returns its id. Absent: the runtime uses a UUID. */
    createSession?: (input: {
        lumpVariables: LumpVariables;
        model?: string;
        workspacePath: string;
    }) => Promise<SessionId>;
    setup?: SetupFn;
    teardown?: TeardownFn;
    /** Factory so parallel lump lines do not share a parse buffer. */
    presentOutput?: PresentOutputFnFactory<Options>;
}
