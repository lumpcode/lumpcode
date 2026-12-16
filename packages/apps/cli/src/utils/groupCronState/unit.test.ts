import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { groupCronStatePath } from '../workerPaths';
import { compactUtcTime, dueCronOccurrence, dueItemId, readGroupCronState, writeGroupCronState } from './main';

const EVERY_5 = { expression: '*/5 * * * *', timezone: 'UTC' };

describe('dueCronOccurrence', () => {
    it('fires the next occurrence after lastFiredAt once it is past', () => {
        const occurrence = dueCronOccurrence({ cron: EVERY_5, lastFiredAt: new Date('2026-12-13T10:00:00Z'), now: new Date('2026-12-13T10:05:10Z') });
        expect(occurrence.due?.toISOString()).toBe('2026-12-13T10:05:00.000Z');
        expect(occurrence.lastFiredAt.toISOString()).toBe('2026-12-13T10:05:00.000Z');
        expect(occurrence.nextFireAt?.toISOString()).toBe('2026-12-13T10:10:00.000Z');
    });

    it('is not due before the next occurrence', () => {
        const occurrence = dueCronOccurrence({ cron: EVERY_5, lastFiredAt: new Date('2026-12-13T10:00:00Z'), now: new Date('2026-12-13T10:04:59Z') });
        expect(occurrence.due).toBeUndefined();
        expect(occurrence.lastFiredAt.toISOString()).toBe('2026-12-13T10:00:00.000Z');
        expect(occurrence.nextFireAt?.toISOString()).toBe('2026-12-13T10:05:00.000Z');
    });

    it('several missed occurrences fire once, as the latest', () => {
        const occurrence = dueCronOccurrence({ cron: EVERY_5, lastFiredAt: new Date('2026-12-13T10:00:00Z'), now: new Date('2026-12-13T12:07:00Z') });
        expect(occurrence.due?.toISOString()).toBe('2026-12-13T12:05:00.000Z');
        expect(occurrence.lastFiredAt.toISOString()).toBe('2026-12-13T12:05:00.000Z');
        // The next tick does not fire the skipped ones.
        expect(dueCronOccurrence({ cron: EVERY_5, lastFiredAt: occurrence.lastFiredAt, now: new Date('2026-12-13T12:07:30Z') }).due).toBeUndefined();
    });

    it('a year of missed occurrences of a seconds cron is found at once, as the latest', () => {
        const startedAt = Date.now();
        const occurrence = dueCronOccurrence({
            cron: { expression: '*/10 * * * * *', timezone: 'UTC' },
            lastFiredAt: new Date('2025-12-01T00:00:00Z'),
            now: new Date('2026-12-13T10:00:07Z'),
        });
        expect(Date.now() - startedAt).toBeLessThan(500);
        expect(occurrence.due?.toISOString()).toBe('2026-12-13T10:00:00.000Z');
        expect(occurrence.nextFireAt?.toISOString()).toBe('2026-12-13T10:00:10.000Z');
    });

    it('a sparse cron fires its latest occurrence within the missed span', () => {
        // Every minute of 03:xx only; down from 01:00 to 04:30: the latest is 03:59.
        const occurrence = dueCronOccurrence({
            cron: { expression: '* 3 * * *', timezone: 'UTC' },
            lastFiredAt: new Date('2026-12-13T01:00:00Z'),
            now: new Date('2026-12-13T04:30:00Z'),
        });
        expect(occurrence.due?.toISOString()).toBe('2026-12-13T03:59:00.000Z');
    });

    it('a new group starts at now and fires nothing', () => {
        const now = new Date('2026-12-13T10:07:00Z');
        const occurrence = dueCronOccurrence({ cron: EVERY_5, now });
        expect(occurrence.due).toBeUndefined();
        expect(occurrence.lastFiredAt).toEqual(now);
        expect(occurrence.nextFireAt?.toISOString()).toBe('2026-12-13T10:10:00.000Z');
    });

    it('clamps a future lastFiredAt to now', () => {
        const now = new Date('2026-12-13T10:07:00Z');
        const occurrence = dueCronOccurrence({ cron: EVERY_5, lastFiredAt: new Date('2027-01-01T00:00:00Z'), now });
        expect(occurrence.due).toBeUndefined();
        expect(occurrence.lastFiredAt).toEqual(now);
        expect(dueCronOccurrence({ cron: EVERY_5, lastFiredAt: occurrence.lastFiredAt, now: new Date('2026-12-13T10:10:01Z') }).due?.toISOString()).toBe(
            '2026-12-13T10:10:00.000Z',
        );
    });

    it('respects the timezone', () => {
        // 08:00 in Paris is 07:00 UTC in winter.
        const cron = { expression: '0 8 * * *', timezone: 'Europe/Paris' };
        const occurrence = dueCronOccurrence({ cron, lastFiredAt: new Date('2026-12-12T07:00:00Z'), now: new Date('2026-12-13T07:30:00Z') });
        expect(occurrence.due?.toISOString()).toBe('2026-12-13T07:00:00.000Z');
        const utc = dueCronOccurrence({ cron: { ...cron, timezone: 'UTC' }, lastFiredAt: new Date('2026-12-12T08:00:00Z'), now: new Date('2026-12-13T07:30:00Z') });
        expect(utc.due).toBeUndefined();
    });
});

describe('dueItemId', () => {
    it('is cron-<group>-<compact UTC time>-<position>, without . or :', () => {
        const id = dueItemId('nightly', new Date('2026-12-13T10:00:00.000Z'), 3);
        expect(id).toBe('cron-nightly-20261213T100000Z-3');
        expect(id).not.toMatch(/[.:]/);
        expect(compactUtcTime(new Date('2026-01-02T03:04:05.678Z'))).toBe('20260102T030405Z');
    });
});

describe('group cron state file', () => {
    let globalConfigFolderPath: string;
    const where = () => ({ globalConfigFolderPath, projectName: 'proj', groupId: 'nightly' });

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'group-cron-state-'));
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    it('round-trips with version 1, written atomically (no temp file left)', async () => {
        expect(await readGroupCronState(where())).toBeUndefined();
        await writeGroupCronState({ ...where(), lastFiredAt: '2026-12-13T10:00:00.000Z' });
        await writeGroupCronState({ ...where(), lastFiredAt: '2026-12-13T10:05:00.000Z' });
        expect(await readGroupCronState(where())).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:05:00.000Z' });
        const filePath = groupCronStatePath(where());
        expect(filePath).toBe(path.join(globalConfigFolderPath, 'workers', 'proj', 'groups', 'nightly.cron.json'));
        expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:05:00.000Z' });
        expect(await fs.readdir(path.dirname(filePath))).toEqual(['nightly.cron.json']);
    });

    it('reads a corrupt file as a new group', async () => {
        const filePath = groupCronStatePath(where());
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, '{ half');
        expect(await readGroupCronState(where())).toBeUndefined();
    });
});
