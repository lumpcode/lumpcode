import { isLumpName, type LumpName } from '@lumpcode/core';

export function isValidLumpName(name: string): name is LumpName {
  return isLumpName(name);
}

export function assertValidLumpName(name: string): { ok: true } | { ok: false; message: string } {
  if (isLumpName(name)) {
    return { ok: true };
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return { ok: false, message: 'Lump name must not be empty' };
  }
  if (trimmed !== name) {
    return { ok: false, message: 'Lump name must not have leading or trailing whitespace' };
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, message: 'Lump name must not contain path separators' };
  }
  return { ok: false, message: 'Invalid lump name' };
}
