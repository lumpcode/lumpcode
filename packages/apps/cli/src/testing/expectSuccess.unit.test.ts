import { type Failure, failure, type Success, success } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { expectFailure, expectSuccess } from './expectSuccess';

describe('expectSuccess', () => {
  it('passes on a success and narrows to its data', () => {
    const result: Success<{ messages: string[] }> | Failure<string> = success({ messages: ['done'] });
    expectSuccess(result);
    expect(result.data.messages).toEqual(['done']);
  });

  it('fails with the failure data in the message', () => {
    expect(() => expectSuccess(failure('local.json is missing'))).toThrow(
      'expected success, got failure: local.json is missing',
    );
  });

  it('inspects non-string failure data', () => {
    expect(() => expectSuccess(failure({ messages: ['boom'] }))).toThrow("{ messages: [ 'boom' ] }");
  });
});

describe('expectFailure', () => {
  it('passes on a failure and narrows to its data', () => {
    const result: Success<number> | Failure<string> = failure('bad input');
    expectFailure(result);
    expect(result.data).toBe('bad input');
  });

  it('fails with the success data in the message', () => {
    expect(() => expectFailure(success(42))).toThrow('expected failure, got success: 42');
  });
});
