/** A JSON value: what a lump config, a history file or a command's options can hold. Arrays may be readonly, so `as const` config fits. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { [key: string]: JsonValue };
/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue };
