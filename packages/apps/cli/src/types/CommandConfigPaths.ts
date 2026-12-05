import type { Logger } from '@lumpcode/core';

export interface CommandConfigPaths {
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Receives deprecation warnings for bundled presets (once per process). */
    logger?: Logger;
}
