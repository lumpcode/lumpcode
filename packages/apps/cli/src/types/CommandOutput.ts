export interface CommandOutput {
  messages: string[];
  data?: unknown;
  /** When true, addCommand skips reprinting messages that were already written to stdout. */
  printed?: boolean;
}
