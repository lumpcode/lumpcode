import type { Logger } from '@lumpcode/core';

/** Logs to `primary` and, when given, to `extra` with a `[supervisor]` prefix. */
export function tee(primary: Logger, extra: Logger | undefined): Logger {
  if (!extra) return primary;
  const both = (level: 'error' | 'warn' | 'info' | 'verbose') => (message: string) => {
    primary[level](message);
    extra[level](`[supervisor] ${message}`);
  };
  const logger: Logger = { error: both('error'), warn: both('warn'), info: both('info'), verbose: both('verbose'), child: () => logger };
  return logger;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.stack ?? error.message : String(error);
}
