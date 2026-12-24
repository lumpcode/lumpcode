export const ALL_UNITS_VALIDATE_COMMAND = [
    'npm run build',
    'npm run check-types',
    'npm run lint',
    'npm run test -w=@lumpcode/core',
    'npm run test -w=@lumpcode/cli-utils',
    'npm run test -w=@lumpcode/recipes',
    'npm run test -w=@lumpcode/dashboard',
    'npm run test -w=@lumpcode/cli',
    'npm run test -w=lumpcode',
].join(' && ');

export const CLI_VALIDATE_COMMAND = [
    'npm run build',
    'npm run check-types',
    'npm run lint',
    'npm run test -w=@lumpcode/cli',
].join(' && ');
