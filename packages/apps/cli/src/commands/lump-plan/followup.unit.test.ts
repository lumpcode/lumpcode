import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inProcessBranchInspection } from '../../testing/inProcessBranchInspection';
import { initLocalGitRepo } from '../../utils';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { command } from './main';

function lumpConfig(followupLine: string): string {
  return `export default {
  contexts: [{ name: 'alpha', variables: {} }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
${followupLine}
};
`;
}

// followup-api: unskip in the impl stage.
describe('lump-plan command: followup', () => {
  let projectRoot: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;

  beforeEach(async () => {
    projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-plan-followup-'));
    globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-plan-followup-global-'));
    localConfigFolderPath = path.join(projectRoot, '.lumpcode');
    await fs.mkdir(path.join(localConfigFolderPath, 'lumps', 'my-lump'), { recursive: true });
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode: 'dedicated', primaryBranch: 'main' } });
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'plan-followup-test' } });
    initLocalGitRepo({ cwd: projectRoot });
  });

  afterEach(async () => {
    await fs.rm(projectRoot, { recursive: true, force: true });
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
  });

  async function plan(followupLine: string, options: Record<string, unknown> = {}) {
    await fs.writeFile(path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'), lumpConfig(followupLine), 'utf-8');
    return command.handlerMaker({
      projectRoot,
      runBranchInspection: inProcessBranchInspection({ projectRoot }),
      localConfigFolderPath,
      globalConfigFolderPath,
    })({ options, arguments: { lumpName: 'my-lump' } });
  }

  it.skip('reports followup: true in --json and prints followup: yes', async () => {
    const line = '  async followup({ onClose }) { onClose(() => undefined); },';
    const json = await plan(line, { json: true });
    expect(json.success).toBe(true);
    if (!json.success) throw new Error('unreachable');
    expect(json.data.data).toMatchObject({ valid: true, followup: true });

    const human = await plan(line);
    expect(human.success).toBe(true);
    if (!human.success) throw new Error('unreachable');
    expect(human.data.messages).toContain('followup: yes');
  });

  it.skip('reports followup: false in --json and prints no followup line without followup', async () => {
    const json = await plan('', { json: true });
    expect(json.success).toBe(true);
    if (!json.success) throw new Error('unreachable');
    expect(json.data.data).toMatchObject({ valid: true, followup: false });

    const human = await plan('');
    expect(human.success).toBe(true);
    if (!human.success) throw new Error('unreachable');
    expect(human.data.messages.some((message) => message.startsWith('followup'))).toBe(false);
  });

  it.skip('fails a followup module path with the 0.12 import hint', async () => {
    const result = await plan("  followup: './followup.ts',");
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data.messages.join('\n')).toContain('not a module path: followup (\'./followup.ts\')');
  });

  it.skip('fails a followup that is not a function', async () => {
    const result = await plan('  followup: { onClose: true },');
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data.messages.join('\n')).toContain('followup must be a function.');
  });
});
