import { describe, expect, it } from 'vitest';

import type { LumpJsConfig } from '../../types';
import { MIGRATE_0_12_DOCS_URL, MODULE_PATH_FIELDS, validateLumpJsConfigFields } from './main';

const workflow = async () => ({ message: 'ok' });
const contexts: unknown[] = [];

function validate(config: Record<string, unknown>) {
  return validateLumpJsConfigFields({
    config: config as LumpJsConfig,
    lumpName: 'my-lump',
    localConfigFolderPath: '/tmp/project/.lumpcode',
  });
}

// followup-api: unskip in the impl stage.
describe('validateLumpJsConfigFields: followup', () => {
  it.skip('passes a function followup through unchanged', () => {
    const followup = async () => undefined;
    const config = { workflow, contexts, followup };
    expect(validate(config)).toEqual({ success: true, data: config });
  });

  it.skip('passes a config without followup', () => {
    expect(validate({ workflow, contexts }).success).toBe(true);
  });

  it.skip('lists followup with the function fields: a string is a 0.12 module path', () => {
    expect(MODULE_PATH_FIELDS).toContain('followup');
    expect(validate({ workflow, contexts, followup: './followup.ts' })).toEqual({
      success: false,
      data: 'Function fields take a function since 0.12.0, not a module path: followup (\'./followup.ts\'). '
        + 'Import the module in config.ts and pass the function, for example: import followup from \'./followup.ts\'. '
        + `See ${MIGRATE_0_12_DOCS_URL}`,
    });
  });

  it.skip('fails a followup that is neither a function nor a string', () => {
    for (const value of [{}, 1, true, null, ['x']]) {
      expect(validate({ workflow, contexts, followup: value })).toEqual({
        success: false,
        data: 'followup must be a function.',
      });
    }
  });

  it.skip('a followup set to undefined counts as absent', () => {
    expect(validate({ workflow, contexts, followup: undefined }).success).toBe(true);
  });
});
