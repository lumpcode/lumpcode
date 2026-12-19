import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "tag-nightly.mjs");
const roots = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

function tempRoot(prefix) {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (rel.startsWith("..") || rel === "") {
        throw new Error(`refusing to use a path outside os.tmpdir(): ${root}`);
    }
    roots.push(root);
    return root;
}

function git(args, cwd) {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) {
  appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\\n");
}
if (args[0] === "repo" && args[1] === "view") {
  console.log(process.env.FAKE_GH_REPO || "lumpcode/lumpcode");
  process.exit(0);
}
if (args[0] === "api") {
  console.log(process.env.FAKE_GH_CI || "");
  process.exit(0);
}
console.error("fake gh: unexpected args: " + args.join(" "));
process.exit(1);
`;

function configureGit(dir) {
    git(["config", "user.email", "test@lumpcode.example"], dir);
    git(["config", "user.name", "Lumpcode Test"], dir);
}

function createFixture() {
    const root = tempRoot("lump-tag-nightly-");
    const origin = join(root, "origin.git");
    const work = join(root, "work");
    git(["init", "--bare", origin], root);
    git(["init", "-b", "dev", work], root);
    configureGit(work);
    writeFileSync(join(work, "README.md"), "fixture\n");
    git(["add", "README.md"], work);
    git(["commit", "-m", "initial"], work);
    git(["remote", "add", "origin", origin], work);
    git(["push", "-u", "origin", "dev"], work);

    const binDir = join(root, "fake-bin");
    mkdirSync(binDir);
    writeFileSync(join(binDir, "gh"), FAKE_GH);
    chmodSync(join(binDir, "gh"), 0o755);
    return { root, origin, work, binDir };
}

function runNightly(fixture, { ci = "completed/success", env = {} } = {}) {
    const log = join(fixture.root, "gh-calls.jsonl");
    const result = spawnSync(process.execPath, [scriptPath], {
        cwd: fixture.work,
        encoding: "utf8",
        env: {
            ...process.env,
            PATH: `${fixture.binDir}${delimiter}${process.env.PATH}`,
            FAKE_GH_LOG: log,
            FAKE_GH_CI: ci,
            ...env,
        },
    });
    const calls = existsSync(log)
        ? readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line))
        : [];
    return { ...result, calls };
}

function remoteTags(fixture) {
    return git(["ls-remote", "--tags", "origin"], fixture.work);
}

describe("tag-nightly.mjs", () => {
    it("creates and pushes a nightly tag for a green dev HEAD", () => {
        const fixture = createFixture();
        const head = git(["rev-parse", "HEAD"], fixture.work);
        const { status, stdout, stderr, calls } = runNightly(fixture);

        expect(stderr).toBe("");
        expect(status).toBe(0);
        const match = /Pushed (nightly-\d{8}-\d{6}-([0-9a-f]{7}))/.exec(stdout);
        expect(match).not.toBeNull();
        const [, tag, shortSha] = match;
        expect(shortSha).toBe(head.slice(0, 7));
        expect(stdout).toMatch(new RegExp(`version: 0\\.0\\.0-nightly\\.\\d{8}-\\d{6}\\.sha-${shortSha}`));
        expect(stdout).toContain("https://github.com/lumpcode/lumpcode/actions/workflows/publish-nightly.yml");
        expect(remoteTags(fixture)).toContain(`refs/tags/${tag}`);
        expect(git(["rev-list", "-n", "1", tag], fixture.work)).toBe(head);
        expect(calls.some((args) => args[0] === "api" && args[1].includes(`/commits/${head}/check-runs`))).toBe(true);
    });

    it("fails when HEAD is not on branch dev", () => {
        const fixture = createFixture();
        git(["checkout", "-b", "feature/other"], fixture.work);
        const { status, stderr } = runNightly(fixture);

        expect(status).not.toBe(0);
        expect(stderr).toMatch(/nightly tags must be created on branch dev/);
        expect(remoteTags(fixture)).toBe("");
    });

    it("fails when dev is behind origin/dev", () => {
        const fixture = createFixture();
        const other = join(fixture.root, "other");
        git(["clone", "--branch", "dev", fixture.origin, other], fixture.root);
        configureGit(other);
        writeFileSync(join(other, "next.txt"), "next\n");
        git(["add", "next.txt"], other);
        git(["commit", "-m", "next"], other);
        git(["push", "origin", "dev"], other);

        const { status, stderr } = runNightly(fixture);
        expect(status).not.toBe(0);
        expect(stderr).toMatch(/is not origin\/dev/);
        expect(remoteTags(fixture)).toBe("");
    });

    it.each([
        ["missing", ""],
        ["running", "in_progress/null"],
        ["failed", "completed/failure"],
    ])("fails without a completed successful ci check (%s)", (_label, ci) => {
        const fixture = createFixture();
        const { status, stderr } = runNightly(fixture, { ci });

        expect(status).not.toBe(0);
        expect(stderr).toMatch(/has no completed ci check run with conclusion success/);
        expect(remoteTags(fixture)).toBe("");
        expect(git(["tag", "--list"], fixture.work)).toBe("");
    });
});
