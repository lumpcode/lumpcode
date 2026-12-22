export type MergeObjs<T, U> = Omit<T, keyof U> & U;
