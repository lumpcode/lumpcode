/**
 * Keeps a child process alive when the parent that reads its stdout and stderr exits: a write
 * to the closed pipe then fails with EPIPE, which, unhandled, crashes the process. A branch
 * discovery child relies on it to finish a slot move on its own (decision 4b, 5a).
 */
export function ignoreClosedOutputPipes(): void {
    for (const stream of [process.stdout, process.stderr]) {
        stream.on('error', (error: NodeJS.ErrnoException) => {
            if (error.code !== 'EPIPE') throw error;
        });
    }
}
