# makeTailFollowSpawnMock

## Problem / repeated pattern

Five test suites cover the followable log tail (`tailFile`, then `completeLogTail` and the three commands built on it). Each one has its own copy of the same `spawn` double for `tail -f`, word for word:

```typescript
function makeFollowSpawnMock(expectedArgs: string[]) {
    return vi.fn((command: string, args: readonly string[]) => {
        expect(command).toBe('tail');
        expect(args).toEqual(expectedArgs);
        const child = new EventEmitter() as ReturnType<typeof nodeSpawn>;
        Object.assign(child, { stdout: null, stderr: null, kill: vi.fn() });
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
    }) as unknown as typeof nodeSpawn;
}
```

Each also copies the same numbered-log fixture next to it:

```typescript
function twelveLines() {
    return Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
}
```

Its expectations are written out again inline: `Array.from({ length: 10 }, (_, i) => \`line ${i + 3}\`)` for the default 10-line tail of that file, and `Array.from({ length: 12 }, (_, i) => \`line ${i + 1}\`)` for `--lines 0`.

The copies:

- `src/utils/tailFile/unit.test.ts` — `twelveLines` L30–32, `makeFollowSpawnMock` L34–43, `EventEmitter` import L1, expectations L57, L77
- `src/utils/completeLogTail/unit.test.ts` — `twelveLines` L50–52, `makeFollowSpawnMock` L54–63, `EventEmitter` import L1, expectations L153, L165
- `src/commands/supervisor-log/unit.test.ts` — `twelveLines` L44–46, `makeFollowSpawnMock` L106–115, `EventEmitter` import L2, expectations L94, L103
- `src/commands/daemon-log/unit.test.ts` — `twelveLines` L42–44, `makeFollowSpawnMock` L126–135, `EventEmitter` import L3, expectations L93–95, L107–109 (3 lines each)
- `src/commands/transcript/unit.test.ts` — `twelveLines` L56–58, `makeFollowSpawnMock` L60–69, `EventEmitter` import L1, expectations L197–199, L219–221 (3 lines each)

All five copies are the same logic: a spawn that stands in for `tail -n <N> -f <file>` and exits at once, so the follow path resolves without a real child process.

## Classification

test helper — every call site is a `*.unit.test.ts`, and the helper is shared by two utils' suites and three commands' suites, so it lives in the shared testing folder (like `createSpyLogger`, which `utils/*/unit.test.ts` already import from `../../testing`).

Target file(s):

- test helper (shared): `packages/apps/cli/src/testing/makeTailFollowSpawnMock.ts` (+ export in `testing/index.ts`)

## Fully typed definition

```typescript
// packages/apps/cli/src/testing/makeTailFollowSpawnMock.ts
import { EventEmitter } from 'node:events';
import { type spawn as nodeSpawn } from 'node:child_process';
import { expect, vi } from 'vitest';

/**
 * Vitest `spawn` double for `tail -f`. Asserts the command is `tail` and its
 * args equal `expectedArgs`, then returns a child that closes with code 0 on
 * the next microtask, so a followed tail resolves at once. Still a `vi.fn`:
 * `expect(spawnFn).toHaveBeenCalledOnce()` works.
 */
export function makeTailFollowSpawnMock(expectedArgs: readonly string[]): typeof nodeSpawn {
    return vi.fn((command: string, args: readonly string[]) => {
        expect(command).toBe('tail');
        expect(args).toEqual(expectedArgs);
        const child = new EventEmitter() as ReturnType<typeof nodeSpawn>;
        Object.assign(child, { stdout: null, stderr: null, kill: vi.fn() });
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
    }) as unknown as typeof nodeSpawn;
}

/** `['line <first>', …]`, `count` entries: the lines a tail of `numberedLogContent` returns. */
export function numberedLines(count: number, first = 1): string[] {
    return Array.from({ length: count }, (_, i) => `line ${i + first}`);
}

/** Log file content `line 1\n…line <count>\n`. */
export function numberedLogContent(count: number): string {
    return `${numberedLines(count).join('\n')}\n`;
}
```

```typescript
// packages/apps/cli/src/testing/index.ts — add
export { makeTailFollowSpawnMock, numberedLines, numberedLogContent } from './makeTailFollowSpawnMock';
```

## Before -> after example

```typescript
// Before (commands/daemon-log/unit.test.ts)
import { EventEmitter } from 'node:events';
// …
function twelveLines() {
    return Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
}
// …
it('prints the whole log with --lines 0', async () => {
    await writeLog(`${projectName}.global`, twelveLines());
    // …
    expect(result.data.messages).toEqual(
        Array.from({ length: 12 }, (_, i) => `line ${i + 1}`),
    );
});

function makeFollowSpawnMock(expectedArgs: string[]) {
    return vi.fn((command: string, args: readonly string[]) => {
        expect(command).toBe('tail');
        expect(args).toEqual(expectedArgs);
        const child = new EventEmitter() as ReturnType<typeof nodeSpawn>;
        Object.assign(child, { stdout: null, stderr: null, kill: vi.fn() });
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
    }) as unknown as typeof nodeSpawn;
}

it('spawns tail -n 10 -f by default in follow mode', async () => {
    const logPath = await writeLog(`${projectName}.global`, 'live\n');
    const spawnFn = makeFollowSpawnMock(['-n', '10', '-f', logPath]);
    // …
});

// After
import { createDaemonCommandTestProject, makeTailFollowSpawnMock, numberedLines, numberedLogContent } from '../../testing';
// …
it('prints the whole log with --lines 0', async () => {
    await writeLog(`${projectName}.global`, numberedLogContent(12));
    // …
    expect(result.data.messages).toEqual(numberedLines(12));
});

it('spawns tail -n 10 -f by default in follow mode', async () => {
    const logPath = await writeLog(`${projectName}.global`, 'live\n');
    const spawnFn = makeTailFollowSpawnMock(['-n', '10', '-f', logPath]);
    // …
});
```

## Affected call sites

In every file: delete the local `makeFollowSpawnMock` and `twelveLines`, and drop the `EventEmitter` import. Keep `spawn as nodeSpawn` where the file still uses it (`makeHandler(spawnFn?: typeof nodeSpawn)` in the three command suites, `vi.fn() as unknown as typeof nodeSpawn` in `tailFile` / `completeLogTail`). Replace `makeFollowSpawnMock(` with `makeTailFollowSpawnMock(`, `twelveLines()` with `numberedLogContent(12)`, `Array.from({ length: 10 }, (_, i) => \`line ${i + 3}\`)` with `numberedLines(10, 3)`, and `Array.from({ length: 12 }, (_, i) => \`line ${i + 1}\`)` with `numberedLines(12)`.

- `src/utils/tailFile/unit.test.ts:1,30-43` — remove the import and the local helpers; add `import { makeTailFollowSpawnMock, numberedLines, numberedLogContent } from '../../testing';`; `twelveLines()` at L46, L63, L71 → `numberedLogContent(12)`; L57 → `numberedLines(10, 3)`; L77 → `numberedLines(12)`; mocks at L84, L94
- `src/utils/completeLogTail/unit.test.ts:1,50-63` — same import change; `twelveLines()` at L119, L143 → `numberedLogContent(12)`; L153 → `numberedLines(10, 3)`; L165 → `numberedLines(12)`; mock at L102
- `src/commands/supervisor-log/unit.test.ts:2,44-46,106-115` — extend the existing `'../../testing'` import; `twelveLines()` at L89, L98; L94 → `numberedLines(10, 3)`; L103 → `numberedLines(12)`; mocks at L119, L130
- `src/commands/daemon-log/unit.test.ts:3,42-44,126-135` — extend the existing `'../../testing'` import; `twelveLines()` at L85, L99, L158; L93–95 → `numberedLines(10, 3)` on one line; L107–109 → `numberedLines(12)` on one line; mocks at L139, L150, L159
- `src/commands/transcript/unit.test.ts:1,56-69` — add an import from `'../../testing'`; `twelveLines()` at L188, L211; L197–199 → `numberedLines(10, 3)`; L219–221 → `numberedLines(12)`; mock at L233

## Estimated lines saved

Each file loses the 10-line mock, the 3-line `twelveLines`, their 2 blank separators and the `EventEmitter` import (~16 lines), and gains about 1 import line: ~15 × 5 = ~75 lines. Collapsing the four 3-line `Array.from` expectations in `daemon-log` and `transcript` saves another ~8. That makes ~83 lines removed and ~30 added (the helper file and the barrel line), so ~50 lines saved net. Test helpers need no test file of their own.

## Non-goals

- No change to `tailFile`, `completeLogTail`, or the `daemon-log` / `supervisor-log` / `transcript` handlers; this refactors tests only and keeps their behavior.
- Do not fold in the no-spawn double `vi.fn() as unknown as typeof nodeSpawn` (one line; also used with other meanings in `restart` and `runSuperviseLocalPass` tests), the per-suite `writeLog` / `makeHandler` helpers (they write different paths and build different commands), or other packages.
- Do not change test names, assertions, or the args each test expects.

## Acceptance criteria

- [ ] `packages/apps/cli/src/testing/makeTailFollowSpawnMock.ts` exists with the definition above; `makeTailFollowSpawnMock`, `numberedLines` and `numberedLogContent` are re-exported from `src/testing/index.ts`
- [ ] All five listed suites use it; no local `makeFollowSpawnMock` / `twelveLines` remains, and no `Array.from({ length: 1x }, (_, i) => \`line …\`)` remains in those suites (`grep -rn "makeFollowSpawnMock\|twelveLines" packages/apps/cli/src` finds nothing)
- [ ] Meaningful net line reduction across call sites (about 50 lines); the test helper needs no test file of its own
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass, and `npm run check-types` passes; only `packages/apps/cli` is touched
