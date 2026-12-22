import os from 'node:os';
import path from 'node:path';

export const globalConfigFolderPath = path.join(os.homedir(), '.lumpcode');

export const localConfigFolderPath = path.join(process.cwd(), '.lumpcode');
