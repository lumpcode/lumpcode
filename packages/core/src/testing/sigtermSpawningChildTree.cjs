'use strict';

// The root exits on SIGTERM (default handling); its child ignores SIGTERM and spawns a grandchild
// on SIGTERM, after the root is gone (so the child has been reparented out of the root's tree).

const { spawn } = require('node:child_process');

const readyFile = process.env.LUMPCODE_TREE_READY_FILE || '';
const grandchildFile = process.env.LUMPCODE_TREE_GRANDCHILD_FILE || '';

const childSource = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let spawned = false;
process.on('SIGTERM', () => {
  if (spawned) return;
  spawned = true;
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
    stdio: 'ignore',
  });
  if (grandchild.pid !== undefined) {
    fs.writeFileSync(${JSON.stringify(grandchildFile)}, JSON.stringify({ pids: [grandchild.pid] }) + '\\n', 'utf8');
  }
});
fs.writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pids: [process.ppid, process.pid] }) + '\\n', 'utf8');
setInterval(() => {}, 60_000);
`;

spawn(process.execPath, ['-e', childSource], { stdio: 'ignore' });

setInterval(() => {}, 60_000);
