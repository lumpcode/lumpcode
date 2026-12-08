#!/usr/bin/env node

const { spawn } = require('node:child_process');
const path = require('node:path');

const distEntry = path.join(__dirname, '..', 'dist', 'index.js');

const child = spawn(process.execPath, [distEntry, ...process.argv.slice(2)], {
    stdio: 'inherit',
    cwd: process.cwd(),
    windowsHide: true,
});

child.on('error', (error) => {
    console.error(error);
    process.exit(1);
});

child.on('close', (code, signal) => {
    if (signal) {
        process.kill(process.pid, signal);
        return;
    }
    process.exit(code ?? 1);
});
