import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pkgRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function isNpmIgnoreScriptsEnabled() {
    return process.env.npm_config_ignore_scripts === 'true';
}

function isCiEnvironment() {
    return process.env.CI === 'true';
}

function isCliBundleMissing() {
    return !fs.existsSync(path.join(pkgRoot, 'dist', 'index.js'));
}

function isMonorepoDevCheckout() {
    return fs.existsSync(path.join(pkgRoot, 'src', 'root.ts'));
}

function shouldSkipPostinstall() {
    return (
        isNpmIgnoreScriptsEnabled()
        || isCiEnvironment()
        || isCliBundleMissing()
        || isMonorepoDevCheckout()
    );
}

function logVerbose(message) {
    if (process.env.LUMPCODE_INSTALL_VERBOSE === '1') {
        console.log(`[lumpcode] ${message}`);
    }
}

async function main() {
    if (shouldSkipPostinstall()) {
        logVerbose('postinstall: skipped preset install');
        return;
    }

    const modulePath = path.join(pkgRoot, 'dist', 'installPresetCommands.mjs');
    const {
        installPresetCommands,
        resolveGlobalConfigFolderPath,
        resolveNpmBundlePresetsDir,
    } = await import(pathToFileURL(modulePath).href);

    const { version } = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));

    const presetResult = await installPresetCommands({
        bundlePresetsDir: resolveNpmBundlePresetsDir(pkgRoot),
        globalConfigFolderPath: resolveGlobalConfigFolderPath(),
        version,
        overwrite: true,
    });
    if (presetResult.installed) {
        logVerbose(`postinstall: reinstalled ${presetResult.count} preset command module(s)`);
    } else {
        logVerbose(`postinstall: preset install skipped (${presetResult.reason ?? 'unknown'})`);
    }
}

main().catch((error) => {
    logVerbose(`postinstall: install failed (${error instanceof Error ? error.message : String(error)})`);
});
