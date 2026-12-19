import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { formatNightlyTag, parseNightlyTag } from './nightly-release.mjs';

const helper = join(dirname(fileURLToPath(import.meta.url)), 'nightly-release.mjs');
const COMMIT = 'abc1234def5678901234567890abcdef12345678';

function runHelper(args, env = {}) {
    const childEnv = { ...process.env, ...env };
    if (!('GITHUB_REF_NAME' in env)) delete childEnv.GITHUB_REF_NAME;
    if (!('GITHUB_SHA' in env)) delete childEnv.GITHUB_SHA;
    return spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8', env: childEnv });
}

describe('parseNightlyTag', () => {
    it('derives the npm version, timestamp and short SHA from a valid tag', () => {
        expect(parseNightlyTag('nightly-20261219-143205-abc1234', COMMIT)).toEqual({
            ok: true,
            version: '0.0.0-nightly.20261219-143205.sha-abc1234',
            timestamp: '20261219-143205',
            shortSha: 'abc1234',
        });
    });

    it('keeps an all-digit short SHA a valid alphanumeric identifier with the sha- prefix', () => {
        const result = parseNightlyTag('nightly-20261219-000000-0123456', '0123456789abcdef0123456789abcdef01234567');
        expect(result).toMatchObject({ ok: true, version: '0.0.0-nightly.20261219-000000.sha-0123456' });
    });

    it('accepts an uppercase commit SHA from the caller', () => {
        expect(parseNightlyTag('nightly-20261219-143205-abc1234', COMMIT.toUpperCase()).ok).toBe(true);
    });

    it.each([
        ['wrong prefix', 'nighty-20261219-143205-abc1234'],
        ['v-prefixed', 'v0.0.0-nightly-20261219-143205-abc1234'],
        ['missing SHA', 'nightly-20261219-143205'],
        ['short SHA', 'nightly-20261219-143205-abc123'],
        ['long SHA', 'nightly-20261219-143205-abc12345'],
        ['uppercase SHA', 'nightly-20261219-143205-ABC1234'],
        ['non-hex SHA', 'nightly-20261219-143205-abcxyz1'],
        ['short timestamp', 'nightly-2026129-143205-abc1234'],
        ['missing time', 'nightly-20261219-abc1234'],
        ['trailing text', 'nightly-20261219-143205-abc1234-x'],
        ['empty', ''],
    ])('rejects a malformed tag (%s)', (_label, tag) => {
        const result = parseNightlyTag(tag, COMMIT);
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/nightly/);
    });

    it.each([
        ['February 30', 'nightly-20260230-143205-abc1234'],
        ['month 13', 'nightly-20261319-143205-abc1234'],
        ['day 00', 'nightly-20261200-143205-abc1234'],
        ['hour 24', 'nightly-20261219-243205-abc1234'],
        ['minute 60', 'nightly-20261219-146005-abc1234'],
        ['second 60', 'nightly-20261219-143260-abc1234'],
    ])('rejects an impossible UTC timestamp (%s)', (_label, tag) => {
        const result = parseNightlyTag(tag, COMMIT);
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/not a real UTC date and time/);
    });

    it('rejects a tag whose short SHA does not match the tagged commit', () => {
        const result = parseNightlyTag('nightly-20261219-143205-abc1234', 'fff1234def5678901234567890abcdef12345678');
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/names commit abc1234, but it points at fff1234/);
    });

    it('rejects a missing or non-hex commit SHA', () => {
        expect(parseNightlyTag('nightly-20261219-143205-abc1234', undefined).ok).toBe(false);
        expect(parseNightlyTag('nightly-20261219-143205-abc1234', 'not-a-sha').ok).toBe(false);
    });
});

describe('formatNightlyTag', () => {
    it('formats a UTC timestamp and short SHA into the canonical tag and version', () => {
        expect(formatNightlyTag({ now: new Date('2026-12-19T14:32:05.987Z'), commitSha: COMMIT })).toEqual({
            ok: true,
            tag: 'nightly-20261219-143205-abc1234',
            version: '0.0.0-nightly.20261219-143205.sha-abc1234',
        });
    });

    it('lowercases the commit SHA in the tag', () => {
        expect(formatNightlyTag({ now: new Date('2026-12-19T14:32:05Z'), commitSha: COMMIT.toUpperCase() })).toMatchObject({
            ok: true,
            tag: 'nightly-20261219-143205-abc1234',
        });
    });

    it('rejects an invalid date or commit SHA', () => {
        expect(formatNightlyTag({ now: new Date('not a date'), commitSha: COMMIT }).ok).toBe(false);
        expect(formatNightlyTag({ now: new Date('2026-12-19T14:32:05Z'), commitSha: 'not-a-sha' }).ok).toBe(false);
        expect(formatNightlyTag({ now: new Date('2026-12-19T14:32:05Z'), commitSha: undefined }).ok).toBe(false);
    });
});

describe('nightly-release.mjs CLI', () => {
    it('prints the version for a valid tag and commit given as arguments', () => {
        const result = runHelper(['nightly-20261219-143205-abc1234', COMMIT]);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe('0.0.0-nightly.20261219-143205.sha-abc1234');
    });

    it('reads GITHUB_REF_NAME and GITHUB_SHA when no arguments are passed', () => {
        const result = runHelper([], { GITHUB_REF_NAME: 'nightly-20261219-143205-abc1234', GITHUB_SHA: COMMIT });
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe('0.0.0-nightly.20261219-143205.sha-abc1234');
    });

    it('exits nonzero with the error on stderr for a bad tag', () => {
        const result = runHelper(['v1.2.3', COMMIT]);
        expect(result.status).not.toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(/Invalid nightly tag "v1.2.3"/);
    });

    it('exits nonzero when the tag SHA does not match the commit', () => {
        const result = runHelper(['nightly-20261219-143205-abc1234', 'fff1234def5678901234567890abcdef12345678']);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/points at fff1234/);
    });
});
