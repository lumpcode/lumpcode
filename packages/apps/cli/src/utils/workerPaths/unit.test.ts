import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import * as workerPaths from './main';

describe('workerPaths', () => {
  // workspace-handover: unskip in the impl stage.
  it.skip('workerFollowupsDirPath is followups/ in the project worker folder', () => {
    const { workerFollowupsDirPath } = workerPaths as unknown as {
      workerFollowupsDirPath: (input: { globalConfigFolderPath: string; projectName: string }) => string;
    };
    const input = { globalConfigFolderPath: path.join('/home', 'u', '.lumpcode'), projectName: 'p' };

    expect(workerFollowupsDirPath(input)).toBe(path.join('/home', 'u', '.lumpcode', 'workers', 'p', 'followups'));
    expect(path.dirname(workerFollowupsDirPath(input))).toBe(workerPaths.workerDirPath(input));
  });
});
