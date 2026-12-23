import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as consts from '../../consts';
import { createWorkerCommandTestProject } from '../../testing';
import type { Command as CliCommand } from '../../types';
import { removeTempTestDirs } from '../../utils';
import { command as mainCommand } from './main';

describe('followup-close command', () => {
  let projectRoot: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;
  let command: CliCommand;

  beforeEach(async () => {
    ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-followup-close-', projectName: 'followup-close-project' }));
    command = mainCommand;
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
  });

  it('is registered in commands/index.ts as followupClose, named followup-close, and waits 30 s by default', async () => {
    const commands = (await import('../index')) as unknown as Record<string, { name?: string } | undefined>;
    expect(commands.followupClose?.name).toBe('followup-close');
    expect(command.name).toBe('followup-close');
    expect((consts as unknown as Record<string, unknown>).FOLLOWUP_CLOSE_WAIT_MS).toBe(30_000);
  });

  it.each([{}, { force: true }])('an unknown id fails with "Followup \\"<id>\\" not found." (options %o)', async (options) => {
    const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath })({
      options: { json: true, ...options },
      arguments: { id: 'le-missing' },
    });
    expect(result.success).toBe(false);
    expect(result.data.messages).toEqual(['Followup "le-missing" not found.']);
  });

  it('fails outside a lumpcode project', async () => {
    const result = await command.handlerMaker({ projectRoot: globalConfigFolderPath, localConfigFolderPath: `${globalConfigFolderPath}/.lumpcode`, globalConfigFolderPath })({
      options: {},
      arguments: { id: 'le-missing' },
    });
    expect(result.success).toBe(false);
  });
});
