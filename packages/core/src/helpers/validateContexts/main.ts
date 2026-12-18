import type { Context, Failure, JsonObject, JsonValue, Success } from '../../types';
import { failure, success } from '../../utils';

const VALID_CONTEXT_NAME = /^[a-zA-Z0-9_-]+$/;

function kindOf(value: unknown): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    if (typeof value === 'object') {
        const name = Object.getPrototypeOf(value)?.constructor?.name;
        return name && name !== 'Object' ? name : 'object';
    }
    return typeof value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** The JSON copy of `value` (keys set to `undefined` dropped), or the path of the first non-JSON value. */
function toJson(value: unknown, path: string): Success<JsonValue> | Failure<{ path: string; kind: string }> {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return success(value);
    if (typeof value === 'number' && Number.isFinite(value)) return success(value);
    if (Array.isArray(value)) {
        const items: JsonValue[] = [];
        for (let i = 0; i < value.length; i++) {
            const item = toJson(value[i], `${path}[${i}]`);
            if (!item.success) return item;
            items.push(item.data);
        }
        return success(items);
    }
    if (isPlainObject(value)) {
        const object: JsonObject = {};
        for (const [key, entry] of Object.entries(value)) {
            if (entry === undefined) continue;
            const converted = toJson(entry, `${path}.${key}`);
            if (!converted.success) return converted;
            object[key] = converted.data;
        }
        return success(object);
    }
    return failure({ path, kind: kindOf(value) });
}

function validateOptions(name: string, options: unknown): string | undefined {
    if (options === undefined) return undefined;
    if (!isPlainObject(options)) return `Context "${name}": options must be an object (got ${kindOf(options)}).`;
    const { priority, dependsOnContexts } = options;
    if (priority !== undefined && (typeof priority !== 'number' || !Number.isFinite(priority))) {
        return `Context "${name}": options.priority must be a number (got ${kindOf(priority)}).`;
    }
    if (
        dependsOnContexts !== undefined
        && (!Array.isArray(dependsOnContexts) || dependsOnContexts.some((dep) => typeof dep !== 'string'))
    ) {
        return `Context "${name}": options.dependsOnContexts must be an array of context names.`;
    }
    return undefined;
}

/**
 * Validates what `contexts` returned: a list of uniquely named contexts whose variables are a
 * JSON object. Returns the list with keys set to `undefined` dropped, as `JSON.stringify` does.
 */
export function validateContexts(contexts: unknown): Success<Context[]> | Failure<string> {
    if (!Array.isArray(contexts)) {
        return failure(`contexts must return a list of contexts (got ${typeof contexts}).`);
    }

    for (let i = 0; i < contexts.length; i++) {
        const item: unknown = contexts[i];
        if (typeof item !== 'object' || item === null || typeof (item as { name?: unknown }).name !== 'string') {
            return failure(`contexts[${i}] is not a context (needs a name and variables).`);
        }
    }
    const items = contexts as Array<{ name: string; variables?: unknown; options?: unknown }>;

    const invalidNames = items.filter((context) => !VALID_CONTEXT_NAME.test(context.name)).map((context) => context.name);
    if (invalidNames.length > 0) {
        return failure(`Invalid context name(s): ${invalidNames.join(', ')}. Context names must contain only letters, digits, underscores (_), and hyphens (-).`);
    }

    const seen = new Set<string>();
    const duplicateNames: string[] = [];
    for (const { name } of items) {
        if (seen.has(name) && !duplicateNames.includes(name)) duplicateNames.push(name);
        seen.add(name);
    }
    if (duplicateNames.length > 0) {
        return failure(`Duplicate context name(s): ${duplicateNames.join(', ')}. Context names must be unique.`);
    }

    const validated: Context[] = [];
    for (const item of items) {
        const { name, variables, options } = item;
        if (!isPlainObject(variables)) return failure(`Context "${name}": variables must be a JSON object.`);
        const json = toJson(variables, 'variables');
        if (!json.success) {
            return failure(`Context "${name}": ${json.data.path} is not a JSON value (got ${json.data.kind}).`);
        }
        const optionsError = validateOptions(name, options);
        if (optionsError) return failure(optionsError);
        validated.push({ ...item, variables: json.data as JsonObject } as Context);
    }
    return success(validated);
}
