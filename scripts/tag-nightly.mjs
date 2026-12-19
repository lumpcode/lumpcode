#!/usr/bin/env node
/**
 * Create and push a nightly tag for the current `dev` HEAD.
 * Requires: current branch `dev`, HEAD equal to `origin/dev` after fetching,
 * and a completed `ci` check run with conclusion `success` on HEAD.
 *
 * Usage:
 *   npm run nightly
 */

import { spawnSync } from "node:child_process";

import { formatNightlyTag } from "./nightly-release.mjs";

function fail(message) {
  console.error(`nightly: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) {
    fail(`failed to run ${command}: ${result.error.message}`);
  }
  return result;
}

function git(args, options = {}) {
  return run("git", args, options);
}

function gitText(args) {
  const result = git(args);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    fail(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout.trim();
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: npm run nightly");
    console.log(
      "Fetches origin/dev, requires the current branch to be dev at origin/dev with a green ci check, then creates and pushes a nightly tag."
    );
    return;
  }
  if (args.length > 0) {
    fail(`unknown argument(s): ${args.join(" ")} (usage: npm run nightly)`);
  }

  if (git(["rev-parse", "--is-inside-work-tree"]).status !== 0) {
    fail("run this from inside the Lumpcode git checkout.");
  }

  const branchResult = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchResult.status === 0 ? branchResult.stdout.trim() : "";
  if (!branch) {
    fail("nightly tags must be created on branch dev (current: detached HEAD).");
  }
  if (branch !== "dev") {
    fail(`nightly tags must be created on branch dev (current branch: ${branch}).`);
  }

  const fetch = git(["fetch", "--no-tags", "origin", "+refs/heads/dev:refs/remotes/origin/dev"]);
  if (fetch.status !== 0) {
    const detail = (fetch.stderr || fetch.stdout || "").trim();
    fail(`could not fetch origin/dev${detail ? `: ${detail}` : ""}`);
  }

  const head = gitText(["rev-parse", "HEAD"]);
  const originDev = gitText(["rev-parse", "refs/remotes/origin/dev"]);
  if (head !== originDev) {
    fail(
      `HEAD (${head.slice(0, 7)}) is not origin/dev (${originDev.slice(0, 7)}). Check out dev and run git pull first.`
    );
  }

  const repo = run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  if (repo.status !== 0) {
    const detail = (repo.stderr || repo.stdout || "").trim();
    fail(`could not resolve the GitHub repository with gh${detail ? `: ${detail}` : ""}`);
  }
  const slug = repo.stdout.trim();
  if (!slug) {
    fail("gh repo view returned an empty repository name.");
  }

  const runs = run("gh", [
    "api",
    `repos/${slug}/commits/${head}/check-runs?check_name=ci&per_page=100`,
    "--jq",
    '[.check_runs[] | select(.name == "ci") | "\\(.status)/\\(.conclusion)"] | join(" ")',
  ]);
  if (runs.status !== 0) {
    const detail = (runs.stderr || runs.stdout || "").trim();
    fail(`could not read the ci check run for ${head.slice(0, 7)}${detail ? `: ${detail}` : ""}`);
  }
  const ciRuns = runs.stdout.trim();
  const tokens = ciRuns ? ciRuns.split(/\s+/) : [];
  if (!tokens.includes("completed/success")) {
    fail(
      `commit ${head.slice(0, 7)} has no completed ci check run with conclusion success (found: ${ciRuns || "none"}). Wait for CI on dev to finish, then run npm run nightly again.`
    );
  }

  const formatted = formatNightlyTag({ now: new Date(), commitSha: head });
  if (!formatted.ok) {
    fail(formatted.error);
  }
  const { tag, version } = formatted;

  if (git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]).status === 0) {
    fail(`tag ${tag} already exists.`);
  }

  const created = git(["tag", tag]);
  if (created.status !== 0) {
    const detail = (created.stderr || created.stdout || "").trim();
    fail(`could not create tag ${tag}${detail ? `: ${detail}` : ""}`);
  }

  const pushed = git(["push", "origin", `refs/tags/${tag}`]);
  if (pushed.status !== 0) {
    const detail = (pushed.stderr || pushed.stdout || "").trim();
    git(["tag", "-d", tag]);
    fail(`could not push tag ${tag}${detail ? `: ${detail}` : ""}`);
  }

  console.log(`Pushed ${tag}`);
  console.log(`  version: ${version}`);
  console.log(`  commit:  ${head}`);
  console.log(`  actions: https://github.com/${slug}/actions/workflows/publish-nightly.yml`);
  console.log("  install: npm i -g lumpcode@nightly");
}

main();
