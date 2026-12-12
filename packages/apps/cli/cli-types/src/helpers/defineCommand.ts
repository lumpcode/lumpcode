import type { AgentCommandFn, JsonObject } from '@lumpcode/core';

export function defineCommand<Options extends JsonObject = JsonObject>(
  fn: NoInfer<AgentCommandFn<Options>>,
): AgentCommandFn<Options> {
  return fn;
}
