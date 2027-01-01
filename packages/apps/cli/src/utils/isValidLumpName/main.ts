import { isLumpName, type LumpName } from '@lumpcode/core';

export function isValidLumpName(name: string): name is LumpName {
  return isLumpName(name);
}

export function assertValidLumpName(name: string): { ok: true } | { ok: false; message: string } {
  if (isLumpName(name)) return { ok: true };
  if (!name) return { ok: false, message: 'Lump name must not be empty' };
  return { ok: false, message: `Lump name ${JSON.stringify(name)} must use only letters, digits, - and _` };
}
