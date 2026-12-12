export function resolvePresetExtraArgs({ extraArgs } = {}) {
    if (extraArgs === undefined) {
        return [];
    }

    if (!Array.isArray(extraArgs) || !extraArgs.every((entry) => typeof entry === 'string')) {
        throw new Error('extraArgs must be an array of strings');
    }

    return extraArgs;
}
