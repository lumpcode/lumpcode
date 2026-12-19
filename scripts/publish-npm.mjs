#!/usr/bin/env node
/**
 * Build and publish @lumpcode/core, @lumpcode/cli-types, @lumpcode/cli-utils,
 * @lumpcode/recipes, @lumpcode/cli, and lumpcode to npm.
 * Publishes on the `latest` dist-tag unless `--tag` names another one.
 * Does not bump committed versions: `--version` stamps the working tree for
 * this run only and restores every package.json on exit.
 * Skips publish when the package version is already on the registry.
 *
 * Usage:
 *   node scripts/publish-npm.mjs                      # build + publish all (latest)
 *   node scripts/publish-npm.mjs --dry-run             # build + npm pack only
 *   node scripts/publish-npm.mjs --packages recipes
 *   node scripts/publish-npm.mjs --packages core,cli --dry-run
 *   node scripts/publish-npm.mjs --ignore-packages lumpcode
 *   node scripts/publish-npm.mjs --packages core,cli --ignore-packages cli
 *   node scripts/publish-npm.mjs --tag nightly --version 0.0.0-nightly.20261219-143205.sha-abc1234
 *
 * A prerelease version is refused on `latest`: pass an explicit `--tag`.
 * Inside GitHub Actions with an OIDC token (npm trusted publishing) the
 * `npm whoami` login check is skipped; npm exchanges the token at publish.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  isPrereleaseVersion,
  isValidSemver,
  packageSelectionHelp,
  packagesNeededForBuild,
  rewritePackageVersions,
  takePackageSelection,
} from "./npm-packages.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

function npm(args, options = {}) {
  const result = spawnSync("npm", args, {
    cwd: repoRoot,
    stdio: options.inherit ? "inherit" : "pipe",
    encoding: "utf8",
    shell: process.platform === "win32",
    ...options,
  });
  // Ctrl-C reaches the whole process group: the npm child dies on the signal.
  // Stop here (never treat it as "not on the registry" and go on publishing);
  // exiting runs the `exit` handler that restores stamped package.json files.
  if (result.signal) {
    console.error(`npm ${args[0]} interrupted by ${result.signal}`);
    process.exit(1);
  }
  return result;
}

function npmRun(args) {
  const result = npm(args, { stdio: "inherit" });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function getLocalVersion({ packageJson, workspace }) {
  const data = JSON.parse(readFileSync(resolve(repoRoot, packageJson), "utf8"));
  if (typeof data.version !== "string" || !data.version) {
    console.error(`Missing version in ${packageJson} (${workspace})`);
    process.exit(1);
  }
  return data.version;
}

function getRegistryPackageName({ packageJson, workspace }) {
  const data = JSON.parse(readFileSync(resolve(repoRoot, packageJson), "utf8"));
  return typeof data.name === "string" && data.name ? data.name : workspace;
}

function isVersionPublishedOnRegistry(packageName, version) {
  const result = npm(["view", `${packageName}@${version}`, "version", "--json"]);
  if (result.status !== 0) {
    return false;
  }

  const text = result.stdout.trim();
  if (!text) {
    return false;
  }

  try {
    const value = JSON.parse(text);
    if (Array.isArray(value)) {
      return value.includes(version);
    }
    return String(value) === version;
  } catch {
    return text.replace(/^"|"$/g, "") === version;
  }
}

function printUsage() {
  console.log("Usage:");
  console.log(
    "  node scripts/publish-npm.mjs [--dry-run] [--tag <dist-tag>] [--version <semver>]"
  );
  console.log(
    "                               [--packages <ids>] [--ignore-packages <ids>]"
  );
  console.log("");
  console.log("Options:");
  console.log("  --dry-run                 build + npm pack only (no publish)");
  console.log(
    "  --tag <dist-tag>          npm dist-tag to publish on (default: latest)"
  );
  console.log(
    "  --version <semver>        stamp the selected packages and their internal deps"
  );
  console.log(
    "                            to this exact version before building (working tree"
  );
  console.log(
    "                            only, restored on exit; never committed)."
  );
  console.log(
    "                            A prerelease version requires a --tag other than latest."
  );
  console.log(
    `  --packages <ids>          only publish these packages (${packageSelectionHelp()})`
  );
  console.log("                            Builds selected packages plus their build deps.");
  console.log(
    `  --ignore-packages <ids>   skip these packages (${packageSelectionHelp()})`
  );
}

/** Pull `--name <value>` / `--name=<value>` from argv (last one wins). */
function takeValueFlag(argv, name) {
  const rest = [];
  let value;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === name) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`${name} requires a value`);
      }
      value = next;
      i += 1;
      continue;
    }
    if (arg.startsWith(`${name}=`)) {
      value = arg.slice(name.length + 1);
      if (!value) {
        throw new Error(`${name} requires a value`);
      }
      continue;
    }
    rest.push(arg);
  }
  return { value, rest };
}

function isTrustedPublishingEnvironment() {
  return Boolean(
    process.env.GITHUB_ACTIONS &&
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL &&
      process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  );
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  printUsage();
  process.exit(0);
}

const dryRun = argv.includes("--dry-run");
const withoutDryRun = argv.filter((arg) => arg !== "--dry-run");

let packages;
let rest;
let selected;
let ignored;
let distTag;
let stampVersion;
try {
  const tagFlag = takeValueFlag(withoutDryRun, "--tag");
  const versionFlag = takeValueFlag(tagFlag.rest, "--version");
  distTag = tagFlag.value ?? "latest";
  stampVersion = versionFlag.value;
  ({ packages, rest, selected, ignored } = takePackageSelection(versionFlag.rest));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

if (rest.length > 0) {
  console.error(`Unknown argument(s): ${rest.join(" ")}`);
  printUsage();
  process.exit(1);
}

if (isValidSemver(distTag) || !/^[A-Za-z][\w.-]*$/.test(distTag)) {
  console.error(
    `Invalid --tag "${distTag}": use a dist-tag name such as latest or nightly, not a version.`
  );
  process.exit(1);
}

if (stampVersion !== undefined && !isValidSemver(stampVersion)) {
  console.error(`Invalid --version "${stampVersion}": expected a semver version (x.y.z or x.y.z-pre).`);
  process.exit(1);
}

const effectiveVersions = packages.map((pkg) => ({
  pkg,
  version: stampVersion ?? getLocalVersion(pkg),
}));

if (distTag === "latest") {
  const prerelease = effectiveVersions.find(({ version }) =>
    isPrereleaseVersion(version)
  );
  if (prerelease) {
    console.error(
      `Refusing to publish prerelease ${prerelease.pkg.workspace}@${prerelease.version} on the latest dist-tag. ` +
        "Pass an explicit non-latest --tag (e.g. --tag nightly)."
    );
    process.exit(1);
  }
}

if (!dryRun) {
  if (isTrustedPublishingEnvironment()) {
    console.log("Publishing with npm trusted publishing (GitHub Actions OIDC).");
  } else {
    const whoami = npm(["whoami"]);
    if (whoami.status !== 0 || !whoami.stdout?.trim()) {
      console.error("npm whoami failed — run npm login first");
      process.exit(1);
    }
    console.log(`Publishing as npm user: ${whoami.stdout.trim()}`);
  }
}

if (selected || ignored) {
  console.log(
    `Package selection: ${packages.map((pkg) => pkg.workspace).join(", ")}`
  );
}

if (stampVersion !== undefined) {
  const stamped = rewritePackageVersions({
    repoRoot,
    packages,
    versionByWorkspace: new Map(packages.map((pkg) => [pkg.workspace, stampVersion])),
  });
  // Working-tree stamp for this run only: put every package.json back on exit.
  process.on("exit", () => {
    for (const { absolutePath, originalText, changed } of stamped) {
      if (changed) {
        writeFileSync(absolutePath, originalText, "utf8");
      }
    }
  });
  // Without a listener, Node dies on SIGINT/SIGHUP without the `exit` event and
  // leaves the stamp in the tree. Terminal signals hit the npm child too, so
  // npm() sees it killed and exits through the handler above.
  for (const signal of ["SIGINT", "SIGHUP"]) {
    process.on(signal, () => process.exit(1));
  }
  console.log(
    `Stamped ${packages.map((pkg) => pkg.workspace).join(", ")} at ${stampVersion} (restored on exit).`
  );
}

const buildPackages = packagesNeededForBuild(packages);
for (const pkg of buildPackages) {
  if (!pkg.buildScript) {
    continue;
  }
  console.log(`Building ${pkg.workspace}...`);
  npmRun(["run", pkg.buildScript, `-w=${pkg.workspace}`]);
}

if (dryRun) {
  console.log(`Dry run — packing tarballs (no publish, dist-tag ${distTag}):`);
  for (const pkg of packages) {
    console.log(`  ${getRegistryPackageName(pkg)}@${getLocalVersion(pkg)}`);
    npmRun(["pack", `-w=${pkg.workspace}`]);
  }
  console.log("Done. Inspect *.tgz in the repo root.");
  process.exit(0);
}

const published = [];
const skipped = [];

for (const pkg of packages) {
  const packageName = getRegistryPackageName(pkg);
  const version = getLocalVersion(pkg);

  if (isVersionPublishedOnRegistry(packageName, version)) {
    console.log(`Skip ${packageName}@${version} — already on npm`);
    skipped.push(`${packageName}@${version}`);
    continue;
  }

  console.log(`Publishing ${packageName}@${version} (${distTag})...`);
  npmRun([
    "publish",
    `-w=${pkg.workspace}`,
    "--tag",
    distTag,
    "--access",
    "public",
  ]);
  published.push(`${packageName}@${version}`);
}

console.log("");
if (published.length > 0) {
  console.log(`Published: ${published.join(", ")}`);
  console.log("\nInstall with:");
  if (distTag === "latest") {
    console.log("  npm i -g lumpcode");
  } else {
    console.log(`  npm i -g lumpcode@${distTag}`);
  }
} else {
  console.log("Nothing published — all package versions are already on npm.");
}

if (skipped.length > 0) {
  console.log(`Skipped: ${skipped.join(", ")}`);
}
