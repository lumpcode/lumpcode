const LUMP_CONFIG_PATH_REF_WHITESPACE = /\s/;

const COMMAND_MODULE_FILE_EXTENSIONS = ['.ts', '.js'] as const;

function hasAllowedSuffix(value: string, extensions: readonly string[]): boolean {
  return extensions.some((ext) => value.endsWith(ext));
}

function hasLumpConfigPathRefShape(value: string, extensions: readonly string[]): boolean {
  if (LUMP_CONFIG_PATH_REF_WHITESPACE.test(value)) {
    return false;
  }
  return hasAllowedSuffix(value, extensions);
}

export function isCommandFileRef(value: string): boolean {
  return hasLumpConfigPathRefShape(value, COMMAND_MODULE_FILE_EXTENSIONS);
}
