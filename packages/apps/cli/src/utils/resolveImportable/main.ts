import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { Failure, failure, Maybe, success, Success } from "@lumpcode/core";
import { needsTypeScriptTranspile, transpileTypeScriptToCachedMjs } from '../transpileTypeScriptToCachedMjs';

/** ncc bundle: native `import(url)` for arbitrary file URLs often fails; indirect import still works. */
const dynamicImportForBundle = new Function('p', 'return import(p)') as (specifier: string) => Promise<unknown>;

async function importModuleFile(absolutePath: string): Promise<Record<string, unknown>> {
    const fileUrl = pathToFileURL(absolutePath).href;
    // Vitest workers: indirect `import` hits ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING — use real import().
    if (process.env.VITEST) {
        return (await import(fileUrl)) as Record<string, unknown>;
    }
    return (await dynamicImportForBundle(fileUrl)) as Record<string, unknown>;
}

export async function resolveImportable<T>(
    value: string,
    key: Maybe<string> = 'default',
    options?: { importBasePath?: string },
): Promise<Success<T> | Failure<string>> {
    try {
        const absolutePath = options?.importBasePath
            ? path.resolve(options.importBasePath, value)
            : path.resolve(value);

        let importPath = absolutePath;
        if (await needsTypeScriptTranspile(absolutePath)) {
            const transpileResult = await transpileTypeScriptToCachedMjs(absolutePath);
            if (!transpileResult.success) return transpileResult;
            importPath = transpileResult.data;
        }

        const mod = await importModuleFile(importPath);
        const resolved = key ? mod[key] : mod;
        return success(resolved as T);
    }
    catch (error) {
        const hint = missingPackageHint(error);
        return failure(`Failed to import ${value}, error: ${error}${hint ? ` ${hint}` : ''}`);
    }
}

/** For Node's `Cannot find package 'x'` on a package other than `lumpcode`: say where to install it. */
function missingPackageHint(error: unknown): string | undefined {
    if (!error || typeof error !== 'object' || (error as { code?: unknown }).code !== 'ERR_MODULE_NOT_FOUND') {
        return undefined;
    }
    const match = /Cannot find package '([^']+)'/.exec(String((error as { message?: unknown }).message ?? ''));
    const packageName = match?.[1];
    if (!packageName || packageName === 'lumpcode') return undefined;
    return `Install ${packageName} in the project; only lumpcode comes with the lumpcode install.`;
}
