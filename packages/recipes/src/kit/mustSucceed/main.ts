const OUTPUT_TAIL_LENGTH = 2000;

/**
 * Return `result` when it succeeded, narrowed to its succeeded branch (an `AgentResult<T>` gives `output: T`).
 * Otherwise throw with its `error` and output tail, and `result` as `cause`.
 */
export function mustSucceed<R extends { succeeded: boolean; output: unknown; error?: string }>(
  result: R,
  message?: string,
): R & { succeeded: true } {
  if (result.succeeded) {
    return result as R & { succeeded: true };
  }
  const tail = String(result.output).slice(-OUTPUT_TAIL_LENGTH);
  const text = [message ?? 'failed', result.error, tail].filter((part) => part !== undefined && part.length > 0).join('\n');
  throw Object.assign(new Error(text), { cause: result });
}
