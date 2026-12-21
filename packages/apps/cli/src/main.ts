import { Command } from "commander";
import path from "node:path";
import os from "node:os";

import * as commands from './commands';
import { CommandHandlerMaker } from "./types";
import { addCommand } from "./utils/addCommand/main";
import { INTERNAL_ENTRY_ENV, runInternalEntry } from "./utils/internalEntry/main";
import { getProjectName } from "./utils/getProjectName";
import { cliLog } from "./utils/cliLog";
import { removedCliNameMessage } from "./utils/removedCliNames";
import { workerNotRunningWarning } from "./utils/workerNotRunningWarning";
import pkg from "../package.json";

type HandlerMakersInjections = {
    [K in keyof typeof commands]: typeof commands[K]['handlerMaker'] extends CommandHandlerMaker<
    infer INJ, infer I, infer O, infer E
    > ? INJ : never;
}

/**
 * Commands that print no "worker should run" warning: the lifecycle commands (they launch or stop
 * the worker themselves), `worker-status` (it says so on its first line) and the ones that
 * resolve no project.
 */
const NO_WORKER_WARNING_COMMANDS = new Set(['start', 'restart', 'stop', 'setup', 'worker-status', 'login', 'logout', 'reset-presets', 'project-setup']);

/**
 * Before a command that resolves a project: one line on stderr (so `--json` stays parseable)
 * when `state.json` says the worker should run and no supervisor holds its lock. Never
 * launches anything: only `start` and `restart` do (decision 1a).
 */
async function warnWhenWorkerShouldRun(input: { commandName: string; projectRoot: string; globalConfigFolderPath: string }): Promise<void> {
    if (NO_WORKER_WARNING_COMMANDS.has(input.commandName)) return;
    try {
        const name = await getProjectName({ localConfigFolderPath: path.join(input.projectRoot, '.lumpcode'), projectRoot: input.projectRoot });
        if (!name.success) return;
        const warning = await workerNotRunningWarning({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: name.data });
        if (warning) process.stderr.write(`${warning}\n`);
    } catch {
        // A warning must never fail the command.
    }
}

async function makeProgram(input: {
    injections: HandlerMakersInjections;
    globalConfigFolderPath: string;
}) {
    const { injections } = input;

    const program = new Command()
        .name('lumpcode')
        .version(pkg.version, '-v, --version');
    program.hook('preAction', async (_program, actionCommand) => {
        await warnWhenWorkerShouldRun({ commandName: actionCommand.name(), projectRoot: process.cwd(), globalConfigFolderPath: input.globalConfigFolderPath });
    });
    
    const unregisteredCommandNames = new Set(['login', 'logout']);

    for (const [commandExportKey, commandInfo] of Object.entries(commands)) {
        if (unregisteredCommandNames.has(commandInfo.name)) {
            continue;
        }
        const { handlerMaker, name, inputSchema, description } = commandInfo;
        const handler = handlerMaker(injections[commandExportKey as keyof HandlerMakersInjections] as any);
        await addCommand(inputSchema, handler as any, name, description)(program);
    }

    return program;
}

export async function main() {
    // An internal process (executor, later the worker's others): no command parsing. Why these
    // are processes re-running this bundle rather than commands: utils/internalEntry.
    const internalEntry = process.env[INTERNAL_ENTRY_ENV];
    if (internalEntry) {
        await runInternalEntry({ name: internalEntry });
        return;
    }
    // A command or option removed in 0.12.0 fails naming its replacement, not "unknown command".
    const argv = process.argv.slice(2);
    const removed = removedCliNameMessage(argv);
    if (removed !== undefined) {
        cliLog({ messages: removed.split('\n') }, argv.includes('--json'), true);
        process.exitCode = 1;
        return;
    }
    const localConfigFolderPath = path.join(process.cwd(), '.lumpcode');
    const globalConfigFolderPath = path.join(os.homedir(), '.lumpcode');
    const program = await makeProgram({
        globalConfigFolderPath,
        injections: {
            clean: {
                projectRoot: process.cwd(),
            },
            login: {
                authFilePath: undefined,
                isAuthenticatedFn: undefined,
                loginApiFn: undefined,
            },
            logout: {
                authFilePath: undefined,
            },
            projectSetup: {},
            setup: {},
            lumpCreate: {
                projectRoot: process.cwd(),
            },
            lumpStatus: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
            },
            contextStatus: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
            },
            run: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            lumpPlan: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            start: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            stop: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            restart: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            workerStatus: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            dashboard: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            workerLog: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            transcript: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            cancel: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            sessionList: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            sessionDelete: {
                projectRoot: process.cwd(),
                localConfigFolderPath,
                globalConfigFolderPath,
            },
            resetPresets: {
                globalConfigFolderPath,
            },
        },
    });

    await program.parseAsync();
}