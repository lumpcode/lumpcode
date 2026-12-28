import { inspect } from 'node:util';

import type { Failure, Success } from '@lumpcode/core';
import { expect } from 'vitest';

const show = (data: unknown): string => (typeof data === 'string' ? data : inspect(data, { depth: 6 }));

/** Fails the test unless `result` succeeded (the message shows the failure's data), and narrows it to `Success<T>`. */
export function expectSuccess<T>(result: Success<T> | Failure<unknown>): asserts result is Success<T> {
  if (result.success) return;
  expect.unreachable(`expected success, got failure: ${show(result.data)}`);
}

/** Fails the test unless `result` failed (the message shows the success data), and narrows it to `Failure<E>`. */
export function expectFailure<E>(result: Success<unknown> | Failure<E>): asserts result is Failure<E> {
  if (!result.success) return;
  expect.unreachable(`expected failure, got success: ${show(result.data)}`);
}
