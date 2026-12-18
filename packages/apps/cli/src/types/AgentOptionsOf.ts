import type { AgentCommandFn, JsonObject } from '@lumpcode/core';

import type { PresetOptionsByTag } from './PresetOptions';

/**
 * The one mapping from a command type to its options: a module (any object whose `command` is an
 * `AgentCommandFn<O>`, an `import * as` namespace included) gives `O`; a built-in tag gives its
 * `PresetOptionsByTag` entry; any other tag, and the wide `LumpAgentCommand`, give `JsonObject`.
 */
export type AgentOptionsOf<C> =
    [C] extends [{ command: AgentCommandFn<infer O extends JsonObject> }] ? O
        : [C] extends [keyof PresetOptionsByTag]
            // `infer` keeps the generic result within JsonObject (for WorkflowFn's AO constraint).
            ? PresetOptionsByTag[C & keyof PresetOptionsByTag] extends infer O extends JsonObject ? O : JsonObject
            : JsonObject;
