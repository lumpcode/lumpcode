'use strict';

// The root exits on SIGTERM (default handling); its child ignores SIGTERM, so once the root is
// gone the child is reparented out of the root's tree. The child writes the ready file itself,
// after installing its handler.

const { spawn } = require('node:child_process');

const readyFile = process.env.LUMPCODE_TREE_READY_FILE || '';

const childSource = `
process.on('SIGTERM', () => {});
require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pids: [process.ppid, process.pid] }) + '\\n', 'utf8');
setInterval(() => {}, 60_000);
`;

spawn(process.execPath, ['-e', childSource], { stdio: 'ignore' });

setInterval(() => {}, 60_000);
