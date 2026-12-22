import type { Tagged } from '@lumpcode/core';

/** Unique execution queue entry id (`le-<random>`, `[A-Za-z0-9_-]`). */
export type LumpExecutionId = Tagged<string, 'LumpExecutionId'>;

/** Scheduled cron due item id (`cron-<group>-<20261213T100000Z>-<cyclePosition>`). */
export type DueItemId = Tagged<string, 'DueItemId'>;

/** Group config identifier matching `.lumpcode/groups/<id>.{json,yml,yaml}` (`[A-Za-z0-9_-]+`). */
export type GroupId = Tagged<string, 'GroupId'>;

/** Project identifier in `.lumpcode/project.json` (`[A-Za-z0-9_-]+`). */
export type ProjectName = Tagged<string, 'ProjectName'>;
