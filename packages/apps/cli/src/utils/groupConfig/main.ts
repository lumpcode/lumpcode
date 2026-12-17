import * as path from 'node:path';

import { Cron } from 'croner';
import { load as loadYaml } from 'js-yaml';
import * as z from 'zod';

import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { DEFAULT_GROUP_CRON as DEFAULT_GROUP_CRON_EXPRESSION } from '../../consts';
import type { GroupCron } from '../../types/GroupConfig';
import { isGitRefGlob } from '../isGitRefGlob';

/** A group id is the file stem: `[a-zA-Z0-9_-]+`. */
export const GROUP_ID_CHARSET = /^[a-zA-Z0-9_-]+$/;

/** The group's cron when the file has none: every 5 minutes, UTC. */
export const DEFAULT_GROUP_CRON: Required<GroupCron> = { expression: DEFAULT_GROUP_CRON_EXPRESSION, timezone: 'UTC' };

function isTimezone(value: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

function cronError(cron: Required<GroupCron>): string | undefined {
    try {
        new Cron(cron.expression, { paused: true, timezone: cron.timezone });
        return undefined;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

const cronObjectSchema = z
    .object({
        expression: z.string().min(1),
        timezone: z.string().min(1).optional(),
    })
    .strict();

/**
 * A group file (decision 13), strict: `discoveryBranch` exact (no `*` or `?`), weights integers
 * 1 to 10, `cron` a string (UTC) or `{ expression, timezone? }`. Normalized: `cron` always
 * `{ expression, timezone }` (default every 5 minutes in UTC), `disabled` a boolean, `$schema`
 * dropped. A daemon's `maxRunsPerTrigger` is accepted and ignored (`parseGroupConfigFile` warns).
 */
export const groupConfigSchema = z
    .object({
        $schema: z.string().optional(),
        discoveryBranch: z
            .string()
            .min(1)
            .refine((value) => !isGitRefGlob(value), { message: 'discoveryBranch must be an exact branch name (no * or ?)' }),
        include: z.array(z.string().min(1)).optional(),
        exclude: z.array(z.string().min(1)).optional(),
        weights: z.record(z.string().min(1), z.number().int().min(1).max(10)).optional(),
        cron: z.union([z.string().min(1), cronObjectSchema]).optional(),
        disabled: z.boolean().optional(),
        maxRunsPerTrigger: z.unknown().optional(),
    })
    .strict()
    .transform((value, ctx) => {
        const raw: GroupCron | undefined = value.cron === undefined ? undefined : typeof value.cron === 'string' ? { expression: value.cron } : value.cron;
        const cron: Required<GroupCron> = {
            expression: (raw?.expression ?? DEFAULT_GROUP_CRON.expression).trim(),
            timezone: raw?.timezone ?? DEFAULT_GROUP_CRON.timezone,
        };
        if (!isTimezone(cron.timezone)) {
            ctx.addIssue({ code: 'custom', path: ['cron', 'timezone'], message: `unknown timezone "${cron.timezone}"` });
            return z.NEVER;
        }
        const invalid = cronError(cron);
        if (invalid !== undefined) {
            ctx.addIssue({ code: 'custom', path: ['cron'], message: `invalid cron expression "${cron.expression}": ${invalid}` });
            return z.NEVER;
        }
        return {
            discoveryBranch: value.discoveryBranch,
            ...(value.include !== undefined ? { include: value.include } : {}),
            ...(value.exclude !== undefined ? { exclude: value.exclude } : {}),
            weights: value.weights ?? {},
            cron,
            disabled: value.disabled ?? false,
        };
    });

/** A group file after validation and defaults. */
export type NormalizedGroupConfig = z.output<typeof groupConfigSchema>;

export type ParsedGroupConfigFile = {
    id: string;
    config: NormalizedGroupConfig;
    warnings: string[];
};

const EXTENSIONS = new Set(['.json', '.yml', '.yaml']);

/** The group id of `.lumpcode/groups/<id>.{json,yml,yaml}`, or `undefined` for any other file. */
export function groupIdFromPath(filePath: string): string | undefined {
    const ext = path.posix.extname(filePath);
    if (!EXTENSIONS.has(ext)) return undefined;
    const id = path.posix.basename(filePath, ext);
    return GROUP_ID_CHARSET.test(id) ? id : undefined;
}

function formatIssues(error: z.ZodError): string {
    return error.issues.map((issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ');
}

/**
 * Parses one group file (`.json`, `.yml` or `.yaml`, js-yaml for both YAML forms): the id from
 * the file stem, the config validated and normalized. An invalid file is a Failure naming it.
 */
export function parseGroupConfigFile(input: { path: string; text: string }): Success<ParsedGroupConfigFile> | Failure<string> {
    const ext = path.posix.extname(input.path);
    if (!EXTENSIONS.has(ext)) return failure(`${input.path}: a group file ends in .json, .yml or .yaml`);
    const stem = path.posix.basename(input.path, ext);
    if (!GROUP_ID_CHARSET.test(stem)) return failure(`${input.path}: a group id uses [a-zA-Z0-9_-] only (got "${stem}")`);
    let raw: unknown;
    try {
        raw = ext === '.json' ? JSON.parse(input.text) : loadYaml(input.text);
    } catch (error) {
        return failure(`${input.path}: ${ext === '.json' ? 'invalid JSON' : 'invalid YAML'}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = groupConfigSchema.safeParse(raw);
    if (!parsed.success) return failure(`${input.path}: ${formatIssues(parsed.error)}`);
    const warnings: string[] = [];
    if (raw !== null && typeof raw === 'object' && 'maxRunsPerTrigger' in raw) {
        warnings.push(`${input.path}: maxRunsPerTrigger is ignored (a group's weights set each lump's share of a cycle).`);
    }
    return success({ id: stem, config: parsed.data, warnings });
}
