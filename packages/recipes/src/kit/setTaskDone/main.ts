import fs from 'node:fs/promises';
import path from 'node:path';
import { dump as dumpYaml, load as loadYaml } from 'js-yaml';
import type { Context } from '@lumpcode/core';
import { pathExists } from '@lumpcode/core';

export interface SetTaskDoneInput {
    workspacePath: string;
    context: Context;
    /** Context variable holding the backlog items directory. Default `BACKLOG_ITEMS_DIR`. */
    itemsDirVarName?: string;
    /** Context variable naming the item when `BACKLOG_ITEM_DIR` is not set. Default `TASK_NAME`. */
    nameVarName?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function listSubdirNames(dir: string): Promise<string[]> {
    try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return [];
        }
        throw error;
    }
}

/**
 * Merges entries of `fromDir` into `toDir`.
 * Returns true when a source file was kept because that destination path already existed.
 */
async function mergeDirectoryContents(fromDir: string, toDir: string): Promise<boolean> {
    const entries = await fs.readdir(fromDir, { withFileTypes: true });
    let keptConflict = false;

    for (const entry of entries) {
        const src = path.join(fromDir, entry.name);
        const dest = path.join(toDir, entry.name);
        if (!(await pathExists(dest))) {
            await fs.rename(src, dest);
            continue;
        }

        if (entry.isDirectory() && (await fs.stat(dest)).isDirectory()) {
            if (await mergeDirectoryContents(src, dest)) {
                keptConflict = true;
            } else {
                await fs.rmdir(src);
            }
            continue;
        }

        console.warn(
            `[lumpcode/recipes] Cannot move "${src}": destination already exists at ${dest}`,
        );
        keptConflict = true;
    }

    return keptConflict;
}

/**
 * Moves a todo umbrella parent into its completed folder, where finished tickets already live.
 * Writes the stamped desc.yml, merges the rest, and keeps conflicting files in todo/.
 */
async function mergeTodoUmbrellaParentIntoCompleted(input: {
    fromDir: string;
    toDir: string;
    completedDescPath: string;
    updatedDesc: Record<string, unknown>;
}): Promise<void> {
    const { fromDir, toDir, completedDescPath, updatedDesc } = input;
    await fs.mkdir(toDir, { recursive: true });
    await fs.writeFile(completedDescPath, dumpYaml(updatedDesc));
    await fs.rm(path.join(fromDir, 'desc.yml'), { force: true });

    if (!(await mergeDirectoryContents(fromDir, toDir))) {
        await fs.rmdir(fromDir);
    }
}

/**
 * Moves the backlog item from `todo/` to the same relative path under `completed/` and stamps `completedAt`.
 * The item is `BACKLOG_ITEM_DIR` when set, else `todo/<TASK_NAME>`. A missing item is a no-op;
 * an existing destination is a warning, except for an umbrella parent whose tickets already completed (merged).
 */
export async function setTaskDone(
    input: SetTaskDoneInput,
): Promise<{ succeeded: boolean; message?: string }> {
    const itemsDirVarName = input.itemsDirVarName ?? 'BACKLOG_ITEMS_DIR';
    const nameVarName = input.nameVarName ?? 'TASK_NAME';
    const { context, workspacePath } = input;
    const itemsDirRelative = context.variables[itemsDirVarName];
    if (typeof itemsDirRelative !== 'string' || itemsDirRelative.length === 0) {
        throw new Error(
            `setTaskDone: context "${context.name}" must set ${itemsDirVarName} to the backlog items directory`,
        );
    }
    const taskName = stringVariable(context, nameVarName);
    const itemDirRelative = stringVariable(context, 'BACKLOG_ITEM_DIR');
    if (!itemDirRelative && !taskName) {
        throw new Error(
            `setTaskDone: context "${context.name}" must set either BACKLOG_ITEM_DIR or ${nameVarName} to the item to move`,
        );
    }

    const itemsDir = path.join(workspacePath, itemsDirRelative);
    const todoDir = path.join(itemsDir, 'todo');
    const fromDir = itemDirRelative
        ? path.join(workspacePath, itemDirRelative)
        : path.join(todoDir, taskName!);
    const relativeFromTodo = path.relative(todoDir, fromDir);
    if (
        relativeFromTodo === '' ||
        relativeFromTodo.startsWith('..') ||
        path.isAbsolute(relativeFromTodo)
    ) {
        throw new Error(
            `BACKLOG_ITEM_DIR must be a folder under ${todoDir}: ${itemDirRelative ?? fromDir}`,
        );
    }
    const toDir = path.join(itemsDir, 'completed', relativeFromTodo);
    const descPath = path.join(fromDir, 'desc.yml');
    const completedDescPath = path.join(toDir, 'desc.yml');

    if (!(await pathExists(fromDir))) {
        return { succeeded: true, message: `Nothing to move: ${fromDir} does not exist.` };
    }

    const raw = loadYaml(await fs.readFile(descPath, 'utf-8'));
    if (!isPlainObject(raw)) {
        throw new Error(`Backlog desc.yml at ${descPath} must contain a YAML object`);
    }
    const updatedDesc = { ...raw, completedAt: new Date().toISOString() };

    if (await pathExists(toDir)) {
        const isTopLevelParent = relativeFromTodo.split(/[/\\]/).length === 1;
        const hasCompletedTickets = (await listSubdirNames(path.join(toDir, 'tickets'))).length > 0;
        if (isTopLevelParent && hasCompletedTickets) {
            await mergeTodoUmbrellaParentIntoCompleted({
                fromDir,
                toDir,
                completedDescPath,
                updatedDesc,
            });
            return { succeeded: true };
        }

        console.warn(
            `[lumpcode/recipes] Cannot move backlog item "${taskName ?? relativeFromTodo}": already exists at ${toDir}`,
        );
        return { succeeded: true, message: `Not moved: ${toDir} already exists.` };
    }

    await fs.mkdir(path.dirname(toDir), { recursive: true });
    await fs.rename(fromDir, toDir);
    await fs.writeFile(completedDescPath, dumpYaml(updatedDesc));
    return { succeeded: true };
}

function stringVariable(context: Context, name: string): string | undefined {
    const value = context.variables[name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
