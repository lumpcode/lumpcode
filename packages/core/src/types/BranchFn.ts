import type { Context } from './Context';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';

export type BranchFn<V extends LumpVariables = LumpVariables> = (params: {
  contextList: Context[];
  lumpVariables: V;
}) => MaybePromise<string>;
