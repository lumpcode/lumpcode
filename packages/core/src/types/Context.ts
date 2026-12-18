import type { JsonObject } from './Json';

export interface Context<V extends JsonObject = JsonObject> {
    /** Unique in the lump, `[A-Za-z0-9_-]+`. */
    name: string;
    /** JSON only. */
    variables: V;
    options?: {
        priority?: number;
        dependsOnContexts?: string[];
    };
}
