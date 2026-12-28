import { describe, expect, it } from 'vitest';

import { expectFailure } from '../../testing';
import { commandFailure } from './main';

describe('commandFailure', () => {
  it('returns a failure result', () => {
    const result = commandFailure('something went wrong');

    expect(result.success).toBe(false);
  });

  it('wraps the message in a single-item messages array', () => {
    const result = commandFailure('not a lumpcode project');

    expectFailure(result);

    expect(result.data).toEqual({ messages: ['not a lumpcode project'] });
  });

  it('preserves the message string as given', () => {
    const message = 'path with spaces: /tmp/my project — commit or stash';
    const result = commandFailure(message);

    expectFailure(result);

    expect(result.data.messages).toEqual([message]);
  });
});
