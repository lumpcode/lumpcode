import { describe, expect, it } from 'vitest';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import { lumpBranchName, lumpExecutionBranchSuffix } from './main';

describe('lumpExecutionBranchSuffix', () => {
  it('uses the context name when there is one context', () => {
    expect(lumpExecutionBranchSuffix({ lumpExecutionId: 'le-abcdefgh12', contextNames: ['header'] })).toBe('header');
  });

  it('uses 8 characters of the LumpExecution id when there are several contexts', () => {
    expect(
      lumpExecutionBranchSuffix({ lumpExecutionId: 'le-abcdefgh12345', contextNames: ['beta', 'alpha'] }),
    ).toBe('abcdefgh');
  });
});

describe('lumpBranchName', () => {
  it('builds lump/<lump>/<branchSuffix>', () => {
    expect(lumpBranchName({ lumpName: 'refactor', branchSuffix: 'header' })).toBe(`${LUMP_BRANCH_PREFIX}refactor/header`);
  });

  it('carries no hash: the suffix is used as given', () => {
    expect(lumpBranchName({ lumpName: 'refactor', branchSuffix: 'abcdefgh' })).toBe(`${LUMP_BRANCH_PREFIX}refactor/abcdefgh`);
  });

  it.skip('builds <branchPrefix><lump>/<branchSuffix> under a custom branchPrefix', () => {
    expect(lumpBranchName({ lumpName: 'refactor', branchSuffix: 'header', branchPrefix: 'bots/auto/' })).toBe('bots/auto/refactor/header');
  });
});
