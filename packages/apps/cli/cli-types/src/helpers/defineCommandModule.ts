import type { JsonObject } from '@lumpcode/core';

import type { AgentCommandModule } from '../../../src/types/AgentCommandModule';

export function defineCommandModule<Options extends JsonObject = JsonObject>(
  module: NoInfer<AgentCommandModule<Options>>,
): AgentCommandModule<Options> {
  return module;
}
