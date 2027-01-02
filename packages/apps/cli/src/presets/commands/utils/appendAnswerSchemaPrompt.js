// PRESET COMMAND : DO NOT MODIFY THIS FILE

/**
 * For a harness without a native schema flag: appends the JSON Schema the answer must match.
 * Without an answerSchema, returns the prompt unchanged.
 */
export function appendAnswerSchemaPrompt(prompt, answerSchema) {
    if (answerSchema === undefined) return prompt;
    return [
        prompt,
        '',
        'Reply with ONLY a valid JSON value (no prose, no markdown fence) matching this JSON Schema:',
        JSON.stringify(answerSchema),
    ].join('\n');
}
