import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import {
  execAsync,
  type Failure,
  failure,
  getCodeBasePaths,
  pathExists,
  shellSingleQuote,
  type Success,
  success,
} from '@lumpcode/core';

import type { createCliLogger } from '../../utils/createCliLogger';
import { ensurePresetCommandsInstalled } from '../../utils/ensurePresetCommandsInstalled';
import { getCommandPath } from '../../utils/getCommandPath';
import { assertValidLumpName } from '../../utils/isValidLumpName';
import { lumpDirPath } from '../../utils/lumpDirPath';
import {
  ensureLumpcodeTsconfig,
  STUB_LUMP_CONFIG_TYPE_IMPORT,
  writeAuthoringTypes,
} from '../../utils/writeAuthoringTypes';
import {
  AGENT_PRESETS,
  AGENTS_DOCS_URL,
  CONFIG_FILE_NAMES,
  type ConfigFormat,
  type SetupPrompter,
} from './prompter';

const DEFAULT_LUMP_NAME = 'myFirstLump';
const DEFAULT_MATCH_SUFFIX = '.js';
const CUSTOM_COMMAND_VALUE = 'custom';
const COMMIT_ALLOWLIST = [
  '.gitignore',
  '.lumpcode/.gitignore',
  '.lumpcode/project.json',
  '.lumpcode/tsconfig.json',
  '.lumpcode/lumps/',
  '.lumpcode/commands/',
  '.lumpcode/groups/',
] as const;

export async function chooseCommand(input: {
  agentsOnPath: string[];
  prompter: SetupPrompter;
  commandPaths: { localConfigFolderPath: string; globalConfigFolderPath: string };
  note: (line: string) => void;
}): Promise<Success<string> | Failure<string>> {
  const { agentsOnPath, prompter, commandPaths, note } = input;
  if (agentsOnPath.length === 0) {
    note(AGENTS_DOCS_URL);
    return waitForCustomCommandTag({ prompter, commandPaths });
  }
  if (agentsOnPath.length === 1) {
    const tag = agentsOnPath[0]!;
    const useIt = await prompter.confirm({
      message: `Use the ${tag} command for the first lump?`,
      defaultValue: true,
    });
    if (useIt) return success(tag);
    return waitForCustomCommandTag({ prompter, commandPaths });
  }
  const selected = await prompter.select({
    message: 'Which command/agent should the first lump use?',
    choices: [
      ...agentsOnPath.map((tag) => {
        const preset = AGENT_PRESETS.find((agent) => agent.tag === tag);
        return { value: tag, label: preset ? `${preset.label} (${tag})` : tag };
      }),
      { value: CUSTOM_COMMAND_VALUE, label: 'Custom command tag' },
    ],
  });
  if (selected === CUSTOM_COMMAND_VALUE) {
    return waitForCustomCommandTag({ prompter, commandPaths });
  }
  return success(selected);
}

async function waitForCustomCommandTag(input: {
  prompter: SetupPrompter;
  commandPaths: { localConfigFolderPath: string; globalConfigFolderPath: string };
}): Promise<Success<string> | Failure<string>> {
  await ensurePresetCommandsInstalled({ globalConfigFolderPath: input.commandPaths.globalConfigFolderPath });
  while (true) {
    const tag = (await input.prompter.input({ message: 'Command tag (agent module name)' })).trim();
    if (!tag) continue;
    if (await commandTagResolves(tag, input.commandPaths)) return success(tag);
  }
}

async function commandTagResolves(
  tag: string,
  commandPaths: { localConfigFolderPath: string; globalConfigFolderPath: string },
): Promise<boolean> {
  const resolved = await getCommandPath(tag, commandPaths);
  return Boolean(resolved && (await pathExists(resolved)));
}

export async function promptLumpName(input: {
  lumpcodeDir: string;
  prompter: SetupPrompter;
}): Promise<Success<string> | Failure<string>> {
  while (true) {
    const lumpName = (
      await input.prompter.input({ message: 'Lump name', defaultValue: DEFAULT_LUMP_NAME })
    ).trim() || DEFAULT_LUMP_NAME;
    const nameCheck = assertValidLumpName(lumpName);
    if (!nameCheck.ok) continue;
    const lumpDir = lumpDirPath({ localConfigFolderPath: input.lumpcodeDir, lumpName });
    if (await lumpDirHasAnyConfigFile(lumpDir)) continue;
    return success(lumpName);
  }
}

async function lumpDirHasAnyConfigFile(lumpDir: string): Promise<boolean> {
  for (const name of CONFIG_FILE_NAMES) {
    if (await pathExists(path.join(lumpDir, name))) return true;
  }
  return false;
}

export async function chooseConfigFormat(prompter: SetupPrompter): Promise<ConfigFormat> {
  const selected = await prompter.select({
    message: 'First lump config format',
    choices: [
      { value: 'ts', label: 'TypeScript' },
      { value: 'js', label: 'JavaScript' },
    ],
  });
  return selected === 'js' ? 'js' : 'ts';
}

/** `.lumpcode/tsconfig.json` (when missing) and `.lumpcode/.types/`: editor types without a project install. */
export async function writeEditorTypes(input: {
  projectRoot: string;
  logger: ReturnType<typeof createCliLogger>;
  messages: string[];
}): Promise<void> {
  for (const result of [
    await ensureLumpcodeTsconfig({ projectRoot: input.projectRoot }),
    await writeAuthoringTypes({ projectRoot: input.projectRoot, into: 'gitignore' }),
  ]) {
    if (result.success) continue;
    const line = `Editor types not written: ${result.data}`;
    input.messages.push(line);
    input.logger.warn(line);
  }
}

export async function resolveMatchSuffix(input: {
  projectRoot: string;
  prompter: SetupPrompter;
  format: ConfigFormat;
}): Promise<string> {
  const defaultSuffix = input.format === 'ts' ? '.ts' : DEFAULT_MATCH_SUFFIX;
  const scanned = await getCodeBasePaths({ cwd: input.projectRoot });
  const hasDefault = scanned.success
    && scanned.data.some(
      (entry) =>
        !entry.isDir
        && !pathHasNodeModules(toPosix(entry.path))
        && toPosix(entry.path).endsWith(defaultSuffix),
    );
  if (hasDefault) return defaultSuffix;
  while (true) {
    const example = defaultSuffix === '.ts' ? '.js' : '.ts';
    const typed = (
      await input.prompter.input({
        message: `No ${defaultSuffix} files found. File suffix to match (e.g. ${example})`,
      })
    ).trim();
    if (!typed) continue;
    return typed.startsWith('.') ? typed : `.${typed}`;
  }
}

function pathHasNodeModules(relPath: string): boolean {
  return relPath.split('/').includes('node_modules');
}

/**
 * First-lump stub: a contexts function (one context per file with the suffix, outside `.lumpcode/`
 * and `node_modules`) plus a workflow that prompts the agent once per file.
 * The TypeScript stub only imports a type from `lumpcode`, so it runs with no project install.
 */
export function contextsStubSource(input: { format: ConfigFormat; suffix: string; commandTag: string }): string {
  const ts = input.format === 'ts';
  const suffixLit = JSON.stringify(input.suffix);
  const commandLit = JSON.stringify(input.commandTag);
  const str = ts ? ': string' : '';
  const lines = [
    ...(ts ? [STUB_LUMP_CONFIG_TYPE_IMPORT, ''] : []),
    `function contextNameFromPath(filePath${str})${ts ? ': string' : ''} {`,
    "  return filePath.replace(/\\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');",
    '}',
    '',
    `function pathHasNodeModules(filePath${str})${ts ? ': boolean' : ''} {`,
    "  return filePath.split(/[\\\\/]/).includes('node_modules');",
    '}',
    '',
    'export default {',
    `  agent: { command: ${commandLit} },`,
    '  async contexts({ files }) {',
    '    return (await files())',
    "      .filter((file) => !file.isDir && !file.path.startsWith('.lumpcode/') && !pathHasNodeModules(file.path))",
    `      .filter((file) => file.path.endsWith(${suffixLit}))`,
    '      .map((file) => ({ name: contextNameFromPath(file.path), variables: { FILE: file.path } }));',
    '  },',
    '  async workflow({ context, agent }) {',
    '    await agent.prompt(`Improve the code at @${context.variables.FILE}.`);',
    '  },',
    ts ? '} satisfies LumpJsConfig;' : '};',
    '',
  ];
  return lines.join('\n');
}

export async function writeJsTsStub(input: {
  configPath: string;
  format: ConfigFormat;
  suffix: string;
  commandTag: string;
}): Promise<Success<void> | Failure<string>> {
  try {
    await fs.mkdir(path.dirname(input.configPath), { recursive: true });
    await fs.writeFile(input.configPath, contextsStubSource(input), 'utf-8');
    return success(undefined);
  } catch (error: unknown) {
    return failure(`Cannot write ${input.configPath}: ${String(error)}`);
  }
}

export function toPosix(relPath: string): string {
  return relPath.split(path.sep).join('/');
}

export async function commitPush(input: {
  projectRoot: string;
  lumpName: string;
  prompter: SetupPrompter;
  note: (line: string) => void;
  /** Default: `Add Lumpcode setup and <lump>`. */
  subject?: string;
}): Promise<Success<void> | Failure<string>> {
  const existing: string[] = [];
  for (const rel of COMMIT_ALLOWLIST) {
    if (await pathExists(path.join(input.projectRoot, rel))) existing.push(rel);
  }
  const subject = input.subject ?? `Add Lumpcode setup and ${input.lumpName}`;
  const addCmd = existing.length > 0
    ? `git add -- ${existing.map((rel) => shellSingleQuote(rel)).join(' ')}`
    : undefined;
  const commitCmd = `git commit -m ${shellSingleQuote(subject)}`;
  const pushCmd = 'git push -u origin HEAD';
  const choice = await input.prompter.select({
    message: 'Commit and push setup files',
    choices: [
      { value: 'cli', label: 'Let the CLI commit and push' },
      { value: 'manual', label: 'I will run the git commands' },
    ],
  });
  if (choice === 'manual') {
    if (addCmd) input.note(addCmd);
    input.note(commitCmd);
    input.note(pushCmd);
    await input.prompter.pause({ message: 'Run those git commands, then press Enter' });
    return success(undefined);
  }
  if (addCmd) {
    const addResult = await execAsync(addCmd, { cwd: input.projectRoot });
    if (!addResult.success) return failure(`Failed to git add setup files: ${addResult.data.message}`);
  }
  const hasStaged = await execAsync('git diff --cached --quiet', { cwd: input.projectRoot });
  if (!hasStaged.success) {
    const commitResult = await execAsync(commitCmd, { cwd: input.projectRoot });
    if (!commitResult.success) return failure(`Failed to commit setup files: ${commitResult.data.message}`);
  }
  const pushResult = await execAsync(pushCmd, { cwd: input.projectRoot });
  if (!pushResult.success) return failure(`Failed to push setup files: ${pushResult.data.message}`);
  return success(undefined);
}
