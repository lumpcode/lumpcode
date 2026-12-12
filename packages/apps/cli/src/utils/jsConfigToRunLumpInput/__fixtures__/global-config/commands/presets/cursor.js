import { defineCommand, defineCommandSetup, defineCommandTeardown } from '@lumpcode/cli-types';

export const command = defineCommand(({ prompt, model: inputModel }) => {
    const model = inputModel ?? 'composer-2.5';

    return {
        executable: 'cursor-agent',
        args: [
            '-p',
            `"${prompt}"`,
            '--force',
            '--model',
            model,
        ],
    }
});

export const setup = defineCommandSetup(async ({}) => {
    return {};
});

export const teardown = defineCommandTeardown(() => {
    return;
});
