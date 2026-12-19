#!/usr/bin/env node
/**
 * Canonical nightly tag grammar and npm version derivation.
 *
 * Tag:     nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>   (UTC, 7 lowercase hex chars)
 * Version: 0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>
 *
 * The `sha-` prefix keeps the last prerelease identifier alphanumeric even when
 * the short SHA is all digits (a numeric identifier may not have a leading zero).
 *
 * CLI (used by .github/workflows/publish-nightly.yml):
 *   node scripts/nightly-release.mjs [<tag> [<commit-sha>]]
 * Defaults to GITHUB_REF_NAME and GITHUB_SHA. Prints the version on success;
 * prints the error on stderr and exits 1 otherwise.
 */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NIGHTLY_DIST_TAG = "nightly";

const NIGHTLY_TAG_PATTERN =
  /^nightly-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-([0-9a-f]{7})$/;

const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,64}$/;

const TAG_SHAPE = "nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>";

function failure(error) {
  return { ok: false, error };
}

function isRealUtcDateTime({ year, month, day, hour, minute, second }) {
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Build the canonical nightly tag for a UTC build time and commit SHA.
 * @param {{ now?: Date, commitSha: string }} input
 * @returns {{ ok: true, tag: string, version: string } | { ok: false, error: string }}
 */
export function formatNightlyTag({ now = new Date(), commitSha } = {}) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    return failure("Invalid nightly time: expected a valid Date.");
  }
  if (typeof commitSha !== "string" || !COMMIT_SHA_PATTERN.test(commitSha.toLowerCase())) {
    return failure(
      `Invalid commit SHA "${commitSha ?? ""}" for a nightly tag: expected the hex SHA of the tagged commit.`
    );
  }
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replaceAll("-", "");
  const time = iso.slice(11, 19).replaceAll(":", "");
  const shortSha = commitSha.toLowerCase().slice(0, 7);
  const tag = `nightly-${date}-${time}-${shortSha}`;
  const parsed = parseNightlyTag(tag, commitSha);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, tag, version: parsed.version };
}

/**
 * Validate a nightly tag against the tagged commit and derive its npm version.
 * @param {string} tag
 * @param {string} commitSha full (or at least 7-char) SHA of the tagged commit
 * @returns {{ ok: true, version: string, timestamp: string, shortSha: string } | { ok: false, error: string }}
 */
export function parseNightlyTag(tag, commitSha) {
  if (typeof tag !== "string" || tag === "") {
    return failure(`Missing nightly tag (expected ${TAG_SHAPE}).`);
  }
  const match = NIGHTLY_TAG_PATTERN.exec(tag);
  if (!match) {
    return failure(
      `Invalid nightly tag "${tag}": expected ${TAG_SHAPE} with a UTC timestamp and 7 lowercase hex chars of the commit SHA (e.g. nightly-20261219-143205-abc1234).`
    );
  }
  const [, year, month, day, hour, minute, second, shortSha] = match;
  const parts = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
  };
  if (!isRealUtcDateTime(parts)) {
    return failure(
      `Invalid nightly tag "${tag}": ${year}${month}${day}-${hour}${minute}${second} is not a real UTC date and time (YYYYMMDD-HHMMSS).`
    );
  }

  if (typeof commitSha !== "string" || !COMMIT_SHA_PATTERN.test(commitSha.toLowerCase())) {
    return failure(
      `Invalid commit SHA "${commitSha ?? ""}" for nightly tag "${tag}": expected the hex SHA of the tagged commit.`
    );
  }
  const commitShort = commitSha.toLowerCase().slice(0, 7);
  if (shortSha !== commitShort) {
    return failure(
      `Nightly tag "${tag}" names commit ${shortSha}, but it points at ${commitShort}. Recreate the tag from the commit it names.`
    );
  }

  const timestamp = `${year}${month}${day}-${hour}${minute}${second}`;
  return {
    ok: true,
    version: `0.0.0-nightly.${timestamp}.sha-${shortSha}`,
    timestamp,
    shortSha,
  };
}

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const [tagArg, shaArg] = process.argv.slice(2);
  const result = parseNightlyTag(
    tagArg ?? process.env.GITHUB_REF_NAME,
    shaArg ?? process.env.GITHUB_SHA
  );
  if (!result.ok) {
    console.error(result.error);
    process.exit(1);
  }
  console.log(result.version);
}
