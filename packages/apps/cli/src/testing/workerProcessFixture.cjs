// Stands in for a worker supervisor or orchestrator (or a 0.11 process) in unit and integration
// tests, which have no CLI bundle. Two ways to start it:
// - as `entryScript` of spawnInternalEntry: LUMPCODE_INTERNAL_ENTRY names the process, the JSON
//   input on stdin gives { projectRoot, globalConfigFolderPath }, the project name is read from
//   <projectRoot>/.lumpcode/project.json; WORKER_FIXTURE_MODE gives the mode;
// - with arguments: --process <supervisor|orchestrator> --globalConfigFolderPath <dir>
//   --projectName <name> [--mode stay|exit|ignore-term] [--legacy daemon|supervisor] [--ready <file>].
// Modes: stay (holds the lock until SIGTERM, then releases it and exits), exit (exits at once),
// ignore-term (holds the lock and ignores SIGTERM). The lock protocol is the worker's: a file
// <pid>.<startId>.<token>.lock created with 'wx' under locks/<process>/; a second live file makes
// the copy remove its own and exit (fail mode). --legacy writes the 0.11 pid and meta files instead.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function arg(name) {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
}

function startIdOf(pid) {
    try {
        if (process.platform === 'linux') {
            const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
            return raw.slice(raw.lastIndexOf(')') + 2).split(' ')[19];
        }
        if (process.platform === 'darwin') {
            const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).toString();
            return String(Math.floor(Date.parse(`${out.trim()} UTC`) / 1000));
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function alive(pid, startId) {
    try {
        process.kill(pid, 0);
    } catch (error) {
        if (error.code !== 'EPERM') return false;
    }
    if (startId === 'x') return true;
    const current = startIdOf(pid);
    return current === undefined || current === startId;
}

function readStdin() {
    try {
        return fs.readFileSync(0, 'utf8');
    } catch {
        return '';
    }
}

function main() {
    let processName = arg('process');
    let globalConfigFolderPath = arg('globalConfigFolderPath');
    let projectName = arg('projectName');
    let mode = arg('mode');
    const entry = process.env.LUMPCODE_INTERNAL_ENTRY;
    if (entry) {
        const input = JSON.parse(readStdin() || '{}');
        processName = entry;
        globalConfigFolderPath = input.globalConfigFolderPath;
        const projectJson = JSON.parse(fs.readFileSync(path.join(input.projectRoot, '.lumpcode', 'project.json'), 'utf8'));
        projectName = projectJson.projectName;
        mode = mode || process.env.WORKER_FIXTURE_MODE;
    }
    mode = mode || 'stay';
    const ready = arg('ready');
    const legacy = arg('legacy');

    if (mode === 'exit') process.exit(0);

    const startId = startIdOf(process.pid) || 'x';
    let ownFiles = [];
    if (legacy) {
        const startedAt = new Date().toISOString();
        if (legacy === 'supervisor') {
            const dir = path.join(globalConfigFolderPath, 'supervisor');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `${projectName}.pid`), String(process.pid));
            fs.writeFileSync(path.join(dir, `${projectName}.meta.json`), JSON.stringify({ projectRoot: process.cwd(), startedAt }));
            ownFiles = [path.join(dir, `${projectName}.pid`), path.join(dir, `${projectName}.meta.json`)];
        } else {
            const dir = path.join(globalConfigFolderPath, 'daemons');
            fs.mkdirSync(dir, { recursive: true });
            const base = path.join(dir, `${projectName}.${legacy === 'daemon' ? 'global' : legacy}.daemon`);
            fs.writeFileSync(`${base}.pid`, String(process.pid));
            fs.writeFileSync(`${base}.meta.json`, JSON.stringify({ pid: process.pid, startedAt, inFlightRuns: [] }));
            ownFiles = [`${base}.pid`, `${base}.meta.json`];
        }
    } else {
        const dir = path.join(globalConfigFolderPath, 'workers', projectName, 'locks', processName);
        fs.mkdirSync(dir, { recursive: true });
        const own = `${process.pid}.${startId}.${crypto.randomBytes(6).toString('hex')}.lock`;
        fs.writeFileSync(path.join(dir, own), JSON.stringify({ version: 1, startedAt: new Date().toISOString(), cliVersion: 'fixture' }), { flag: 'wx' });
        // Fail mode: another live file means another copy holds the lock.
        const other = fs.readdirSync(dir).find((name) => {
            const match = /^(\d+)\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+\.lock$/.exec(name);
            return name !== own && match && alive(Number(match[1]), match[2]);
        });
        if (other) {
            fs.rmSync(path.join(dir, own), { force: true });
            process.exit(0);
        }
        ownFiles = [path.join(dir, own)];
    }
    if (ready) fs.writeFileSync(ready, JSON.stringify({ pid: process.pid, startId }));

    const release = () => {
        if (!legacy) for (const file of ownFiles) fs.rmSync(file, { force: true });
        process.exit(0);
    };
    process.on('SIGTERM', mode === 'ignore-term' ? () => undefined : release);
    process.on('SIGHUP', mode === 'ignore-term' ? () => undefined : release);
    process.on('SIGINT', release);
    setInterval(() => undefined, 60_000);
}

main();
