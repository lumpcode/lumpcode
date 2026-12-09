import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { commandFailure } from '../../utils/commandFailure';
import { assertValidLumpName } from '../../utils/isValidLumpName';
import { localConfigFolderPath } from '../../utils/localConfigFolderPath';
import { lumpDirPath } from '../../utils/lumpDirPath';
import { readLocalConfig } from '../../utils/readLocalConfig';
import { readProjectJson } from '../../utils/readProjectJson';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
import {
    ensureLumpcodeTsconfig,
    STUB_LUMP_CONFIG_TYPE_IMPORT,
    writeAuthoringTypes,
} from '../../utils/writeAuthoringTypes';

const CONFIG_FILE_NAMES = ['config.json', 'config.js', 'config.ts'] as const;

type LumpConfigFormat = 'js' | 'json' | 'ts';

const inputSchema = z
    .object({
        options: baseCommandOptionsSchema.extend({
            config: z
                .string()
                .optional()
                .describe('Configuration file format: ts, js, or json (default ts; json is deprecated)'),
        }),
        arguments: z.object({
            lumpName: z.string().describe('The name of the lump to create'),
        }),
    })
    .superRefine((data, ctx) => {
        const raw = data.options.config ?? 'ts';
        if (raw !== 'js' && raw !== 'json' && raw !== 'ts') {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'option config must be json, js, or ts',
                path: ['options', 'config'],
            });
        }
    });

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: { lumpName: string; configPath: string; configFormat: LumpConfigFormat };
};

export interface Injections {
    projectRoot: string;
}

function normalizeConfigFormat(raw: string | undefined): LumpConfigFormat {
    const v = raw ?? 'ts';
    if (v === 'js' || v === 'json' || v === 'ts') return v;
    return 'ts';
}

async function lumpDirHasAnyConfigFile(lumpDir: string): Promise<boolean> {
    for (const name of CONFIG_FILE_NAMES) {
        const exists = await fs
            .access(path.join(lumpDir, name))
            .then(() => true)
            .catch(() => false);
        if (exists) return true;
    }
    return false;
}

const defaultStubLinesJson = `{
  "baseBranch": "main",
  "contextListJson": {
    "FILE": "src/{NAME}.ts"
  },
  "prompt": {
    "promptTemplate": "Improve the code at @{FILE}.",
    "command": "claude-code"
  }
}
`;

/** Agent tag written into a new TS/JS stub when the project sets no default `command`. */
export const DEFAULT_STUB_COMMAND = 'cursor';

export const JSON_CONFIG_DEPRECATED =
    'JSON configs are deprecated and removed in 0.12.0: they cannot hold a workflow. Use --config ts (the default) or --config js.';

/**
 * Workflow stub around the same contextListJson as the JSON stub. `command` is left out when the
 * project already sets a default agent. The TypeScript stub only imports a type from `lumpcode`, so it
 * runs with no project install.
 */
export function workflowStubSource(input: { format: 'js' | 'ts'; command: string | undefined }): string {
    const ts = input.format === 'ts';
    const lines = [
        ...(ts ? [STUB_LUMP_CONFIG_TYPE_IMPORT, ''] : []),
        'export default {',
        ...(input.command !== undefined ? [`  command: ${JSON.stringify(input.command)},`] : []),
        '  contextListJson: {',
        "    FILE: 'src/{NAME}.ts',",
        '  },',
        '  async workflow({ context, agent }) {',
        '    await agent.prompt(`Improve the code at @${context.variables.FILE}.`);',
        '  },',
        ts ? '} satisfies LumpJsConfig;' : '};',
        '',
    ];
    return lines.join('\n');
}

/** `undefined` when project.json or local.json already sets a default `command` the lump inherits. */
async function stubCommand(localConfigFolderPath: string): Promise<string | undefined> {
    const [project, local] = await Promise.all([
        readProjectJson({ localConfigFolderPath }),
        readLocalConfig({ localConfigFolderPath }),
    ]);
    const hasDefault = (project.success && typeof project.data.command === 'string')
        || (local.success && typeof local.data.command === 'string');
    return hasDefault ? undefined : DEFAULT_STUB_COMMAND;
}

function fileNameForFormat(format: LumpConfigFormat): string {
    if (format === 'json') return 'config.json';
    if (format === 'ts') return 'config.ts';
    return 'config.js';
}

async function fileBodyForFormat(format: LumpConfigFormat, localConfigFolderPath: string): Promise<string> {
    if (format === 'json') return defaultStubLinesJson;
    return workflowStubSource({ format, command: await stubCommand(localConfigFolderPath) });
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot } = injections;
    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const lumpName = input.arguments.lumpName;
    const nameCheck = assertValidLumpName(lumpName);
    if (!nameCheck.ok) {
        return failure({ messages: [nameCheck.message] });
    }

    const configFormat = normalizeConfigFormat(input.options.config);
    const localConfig = localConfigFolderPath({ projectRoot });
    const lumpDir = lumpDirPath({ localConfigFolderPath: localConfig, lumpName });
    const hasConfig = await lumpDirHasAnyConfigFile(lumpDir);
    if (hasConfig) {
        return failure({
            messages: [
                `Lump "${lumpName}" already has a config (config.json, config.js, or config.ts) under ${lumpDir}`,
            ],
        });
    }

    const relativeConfigPath = path.join(
        path.relative(projectRoot, lumpDir),
        fileNameForFormat(configFormat),
    );
    const absoluteConfigPath = path.join(lumpDir, fileNameForFormat(configFormat));

    try {
        await fs.mkdir(lumpDir, { recursive: true });
        await fs.writeFile(absoluteConfigPath, await fileBodyForFormat(configFormat, localConfig), 'utf-8');
    } catch (error) {
        return failure({
            messages: [`Failed to write lump config: ${String(error)}`],
        });
    }

    const typesWarnings: string[] = [];
    for (const result of [
        await ensureLumpcodeTsconfig({ projectRoot }),
        await writeAuthoringTypes({ projectRoot }),
    ]) {
        if (!result.success) typesWarnings.push(`Editor types not written: ${result.data}`);
    }

    return success({
        messages: [
            `Created lump "${lumpName}" at ${relativeConfigPath}`,
            ...(configFormat === 'json' ? [JSON_CONFIG_DEPRECATED] : []),
            ...typesWarnings,
        ],
        data: { lumpName, configPath: relativeConfigPath, configFormat },
    });
};

export const command = {
    handlerMaker,
    name: 'lump-create',
    description: 'Create a new lump configuration file inside the current project',
    inputSchema,
} satisfies Command;
