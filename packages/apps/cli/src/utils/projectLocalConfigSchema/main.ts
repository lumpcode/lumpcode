import * as z from 'zod';

import { ignoredJsonSchemaKey } from '../ignoredJsonSchemaKey';
import { isCommandFileRef } from '../lumpConfigPathRef';

const VALID_PROJECT_NAME = /^[a-zA-Z0-9_-]+$/;

function isValidProjectName(name: string): boolean {
    return VALID_PROJECT_NAME.test(name);
}

export const primaryBranchesSchema = z
    .array(z.string().min(1))
    .min(1, 'primaryBranches must not be empty')
    .superRefine((branches, ctx) => {
        const seen = new Set<string>();
        for (const branch of branches) {
            if (seen.has(branch)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: 'duplicate primary branch names are not allowed',
                });
                return;
            }
            seen.add(branch);
        }
    });

const tagCommandSchema = z
    .string()
    .min(1)
    .superRefine((value, ctx) => {
        if (isCommandFileRef(value)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message:
                    'command must be a registered tag (not a .ts/.js file path); file-path commands are only allowed in lump config',
            });
        }
    });

const sharedPrimaryFields = {
    primaryBranch: z.string().min(1, 'primaryBranch must be a non-empty string').optional(),
    projectBaseBranch: z.string().min(1, 'projectBaseBranch must be a non-empty string').optional(),
    primaryBranches: primaryBranchesSchema.optional(),
} as const;

const sharedLumpDefaultFields = {
    command: tagCommandSchema.optional(),
    maximumNumberOfConcurrentBranches: z.number().optional(),
    keepHistory: z.boolean().optional(),
    writeTranscripts: z.boolean().optional(),
} as const;

const sharedRefreshCommandField = {
    refreshCommand: z.string().min(1).optional(),
    /** Globs of ignored files copied from the main worktree into every worktree Lumpcode creates. */
    envFiles: z.array(z.string().min(1, 'envFiles entries must be non-empty glob strings')).optional(),
} as const;

const logRetentionField = {
    logRetention: z
        .object({
            maxAgeDays: z
                .number({ error: 'maxAgeDays must be an integer ≥ 0' })
                .int({ error: 'maxAgeDays must be an integer ≥ 0' })
                .min(0, { error: 'maxAgeDays must be an integer ≥ 0' }),
        })
        .strict()
        .optional(),
} as const;

export const projectJsonConfigSchema = ignoredJsonSchemaKey(
    z
        .object({
            projectName: z
                .string()
                .trim()
                .min(1, 'projectName must be a non-empty string')
                .refine(isValidProjectName, {
                    message:
                        'projectName must use only letters, digits, underscores (_), and hyphens (-), with no spaces',
                }),
            ...sharedPrimaryFields,
            ...sharedLumpDefaultFields,
            ...sharedRefreshCommandField,
        })
        .strict(),
);

export const localJsonConfigSchema = ignoredJsonSchemaKey(
    z
        .object({
            mode: z.enum(['shared', 'dedicated']),
            /** Removed in 0.12.0: accepted whatever its value, ignored with a warning (`readProjectLocalConfig`). */
            workspaceStrategy: z.unknown().optional(),
            disabled: z.boolean().optional(),
            maxParallelRun: z
                .number({ error: 'maxParallelRun must be a positive integer' })
                .int({ error: 'maxParallelRun must be a positive integer' })
                .positive({ error: 'maxParallelRun must be a positive integer' })
                .optional(),
            /** Discovery worktree pool size, main worktree included (local only). */
            maxDiscoveryWorktrees: z
                .number({ error: 'maxDiscoveryWorktrees must be a positive integer' })
                .int({ error: 'maxDiscoveryWorktrees must be a positive integer' })
                .positive({ error: 'maxDiscoveryWorktrees must be a positive integer' })
                .optional(),
            ...sharedPrimaryFields,
            ...sharedLumpDefaultFields,
            ...sharedRefreshCommandField,
            verbose: z.boolean().optional(),
            ...logRetentionField,
        })
        .strict(),
);

function hasPrimarySource(value: {
    primaryBranch?: string;
    primaryBranches?: string[];
    projectBaseBranch?: string;
}): boolean {
    return (
        value.primaryBranch !== undefined ||
        value.projectBaseBranch !== undefined ||
        value.primaryBranches !== undefined
    );
}

export const resolvedProjectLocalConfigSchema = z
    .object({
        projectName: z
            .string()
            .trim()
            .min(1)
            .refine(isValidProjectName, {
                message:
                    'projectName must use only letters, digits, underscores (_), and hyphens (-), with no spaces',
            }),
        mode: z.enum(['shared', 'dedicated']),
        disabled: z.boolean().optional(),
        maxParallelRun: z
            .number()
            .int()
            .positive()
            .optional(),
        maxDiscoveryWorktrees: z.number().int().positive().optional(),
        ...sharedPrimaryFields,
        ...sharedLumpDefaultFields,
        ...sharedRefreshCommandField,
        verbose: z.boolean().optional(),
        ...logRetentionField,
    })
    .strict()
    .superRefine((value, ctx) => {
        if (!hasPrimarySource(value)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message:
                    'primaryBranch or primaryBranches is required after merging .lumpcode/project.json and .lumpcode/local.json (either file may supply it)',
                path: ['primaryBranch'],
            });
        }
    });

/** Plain type (no `zod` in the published typings); kept equal to `z.infer` of the schema by a type test. */
export type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';

export function formatZodIssues(error: z.ZodError): string {
    return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}
