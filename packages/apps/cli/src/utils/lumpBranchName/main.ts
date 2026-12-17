import { LUMP_BRANCH_PREFIX } from '../../consts';

/** Work branch `lump/<lump>/<branchSuffix>`, fixed by the planner. */
export function lumpBranchName(input: { lumpName: string; branchSuffix: string }): string {
    return `${LUMP_BRANCH_PREFIX}${input.lumpName}/${input.branchSuffix}`;
}

/**
 * A LumpExecution's branch suffix: the name of its only context, else 8 characters of its id
 * (`lumpExecutionId.slice(3, 11)`, after `le-`). Unique: two live LumpExecutions never share a context.
 */
export function lumpExecutionBranchSuffix(input: { lumpExecutionId: string; contextNames: string[] }): string {
    if (input.contextNames.length === 1) return input.contextNames[0]!;
    return input.lumpExecutionId.slice(3, 11);
}
