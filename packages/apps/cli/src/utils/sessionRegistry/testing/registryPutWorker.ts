/**
 * Child process for the concurrent registry test: puts `count` ephemeral records tagged `prefix`.
 * Args: <globalConfigFolderPath> <projectName> <prefix> <count>
 */
import { openSessionRegistry } from '../main';

const [globalConfigFolderPath, projectName, prefix, countRaw] = process.argv.slice(2);
const noop = () => {};
const logger = { error: noop, warn: noop, info: noop, verbose: noop, child: () => logger };
const registry = openSessionRegistry({ globalConfigFolderPath: globalConfigFolderPath!, projectName: projectName!, logger });

for (let i = 0; i < Number(countRaw); i++) {
    await registry.put({
        sessionId: `${prefix}-${i}`,
        lump: 'lump',
        context: 'ctx',
        command: 'claude-code',
        loadable: true,
        cwd: '/workspace',
        baseBranch: 'main',
        discoveryBranch: 'main',
        lifespan: 'ephemeral',
        owner: { pid: process.pid, startId: 'x' },
        lastUsedAt: new Date().toISOString(),
    });
}
