export function cliLog(
  jsonToOutput: ({
    messages: string[];
    data?: unknown;
  }),
  outputFullJson?: boolean,
  error?: boolean,
) {
  const logFn = error ? console.error : console.log;

  if (outputFullJson) {
    logFn(JSON.stringify(jsonToOutput));
  } else {
    jsonToOutput.messages.forEach((message) => logFn(message));
  }
}
