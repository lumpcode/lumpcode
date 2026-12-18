import { success, type ContextResult, type Success } from '@lumpcode/core';

export type SharedRunReviewChoice = 'commit' | 'exit';

const PORCELAIN_HEADER = 'These changes will be committed if you choose c:';
const MENU_VERIFY = 'Verify the updates.';
const MENU_COMMIT = '  [c] Commit with the LUMP marker (does not push)';
const MENU_EXIT = '  [e] Exit without committing — edit the lump and run again';

function writeLine(stdout: NodeJS.WriteStream, line: string): void {
    stdout.write(`${line}\n`);
}

function writeMenu(stdout: NodeJS.WriteStream): void {
    writeLine(stdout, MENU_VERIFY);
    writeLine(stdout, MENU_COMMIT);
    writeLine(stdout, MENU_EXIT);
}

/** `  <name>`, plus `: <message>` on one line when the workflow returned one. */
function contextLine(contextResult: ContextResult): string {
    const message = (contextResult.result.message ?? '').replace(/\r?\n/g, ' ').trim();
    return message ? `  ${contextResult.context.name}: ${message}` : `  ${contextResult.context.name}`;
}

function writeReviewPrompt(
    stdout: NodeJS.WriteStream,
    porcelainLines: string[],
    contextResults: ContextResult[],
): void {
    if (contextResults.length > 0) {
        writeLine(stdout, 'Contexts run:');
        for (const contextResult of contextResults) {
            writeLine(stdout, contextLine(contextResult));
        }
        writeLine(stdout, '');
    }
    writeLine(stdout, PORCELAIN_HEADER);
    for (const line of porcelainLines) {
        writeLine(stdout, line);
    }
    writeLine(stdout, '');
    writeMenu(stdout);
}

function keyFromChunk(chunk: string | Buffer): string {
    return String(chunk).replace(/\r|\n/g, '');
}

/**
 * TTY commit / exit after a shared walk. Always Success.
 * `--json` or `!stdin.isTTY` → `exit` without reading stdin. Ctrl+C / EOF → `exit`.
 */
export async function promptSharedRunReview(input: {
    stdin: NodeJS.ReadStream;
    stdout: NodeJS.WriteStream;
    json: boolean;
    porcelainLines: string[];
    /** The contexts of the run, in run order, listed before the porcelain lines. */
    contextResults?: ContextResult[];
}): Promise<Success<SharedRunReviewChoice>> {
    const { stdin, stdout, json, porcelainLines, contextResults = [] } = input;
    if (json || !stdin.isTTY) {
        return success('exit');
    }

    writeReviewPrompt(stdout, porcelainLines, contextResults);

    return new Promise((resolve) => {
        const rawMode = typeof stdin.setRawMode === 'function' && stdin.isTTY;

        const finish = (choice: SharedRunReviewChoice) => {
            stdin.removeListener('data', onData);
            stdin.removeListener('end', onEnd);
            if (rawMode) {
                stdin.setRawMode(false);
            }
            stdin.pause();
            resolve(success(choice));
        };

        const onData = (chunk: string | Buffer) => {
            const key = keyFromChunk(chunk);
            if (key === '\x03') {
                finish('exit');
                return;
            }
            if (key === 'c' || key === 'C') {
                finish('commit');
                return;
            }
            if (key === 'e' || key === 'E') {
                finish('exit');
                return;
            }
            writeMenu(stdout);
        };

        const onEnd = () => {
            finish('exit');
        };

        if (rawMode) {
            stdin.setRawMode(true);
        }
        stdin.setEncoding('utf8');
        stdin.resume();
        stdin.on('data', onData);
        stdin.on('end', onEnd);
    });
}
