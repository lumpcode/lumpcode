# expectSuccess

## Problem / repeated pattern
CLI tests narrow a `Success<T> | Failure<E>` result (from a util or from a command handler's `Success<CommandOutput> | Failure<CommandOutput>`) with the same two lines before they read `result.data`:

```typescript
expect(result.success).toBe(true);
if (!result.success) throw new Error('unreachable');
expect(result.data.messages[0]).toContain('…');
```

or the failure mirror, `expect(result.success).toBe(false); if (result.success) throw new Error('unreachable');`.

- **332 adjacent pairs in 54 test files**: 200 success and 132 failure. 327 throw `'unreachable'`. The other five throw `result.data`, `` `expected success: ${result.data}` ``, `'expected success'` or `'expected failure'`.
- The `throw` never runs: `expect` already failed the test. It exists only so TypeScript narrows `result` to `Success<T>` / `Failure<E>`.
- When the `expect` fails, Vitest prints `expected false to be true` and nothing else. The failure's message (`result.data`) that explains *why* is lost. A helper can attach it once, for every site.
- `utils/resolveAuthoringPackage/unit.test.ts:19-29` already defines private `assertSuccess` / `assertFailure` copies of the same logic. Without a shared helper, more private copies will follow.

These are the same logic because the expected branch, the narrowing, and the unreachable throw are identical at every site. Only the variable name and the branch differ. (Matched by script: an `if (!?X.success) throw new Error(…)` line directly after an `expect(X.success).toBe(true|false)` line.)

## Classification
test helper: every call site is a `*.test.ts` file or a `testing/` module (`jsConfigToRunLumpInput/testing/testHelpers.ts`). The sites sit in many owners, so the helper is shared.
Target file(s): `packages/apps/cli/src/testing/expectSuccess.ts`, exported from `packages/apps/cli/src/testing/index.ts` (`export { expectFailure, expectSuccess } from './expectSuccess';`).

## Fully typed definition
```typescript
import { inspect } from 'node:util';

import type { Failure, Success } from '@lumpcode/core';
import { expect } from 'vitest';

const show = (data: unknown): string => (typeof data === 'string' ? data : inspect(data, { depth: 6 }));

/** Fails the test unless `result` succeeded (the message shows the failure's data), and narrows it to `Success<T>`. */
export function expectSuccess<T>(result: Success<T> | Failure<unknown>): asserts result is Success<T> {
  if (result.success) return;
  expect.unreachable(`expected success, got failure: ${show(result.data)}`);
}

/** Fails the test unless `result` failed (the message shows the success data), and narrows it to `Failure<E>`. */
export function expectFailure<E>(result: Success<unknown> | Failure<E>): asserts result is Failure<E> {
  if (!result.success) return;
  expect.unreachable(`expected failure, got success: ${show(result.data)}`);
}
```

Notes:
- These must stay `function` declarations with explicit `asserts` signatures. TypeScript refuses assertion calls through an inferred arrow `const`.
- `expect.unreachable` (Vitest, returns `never`) throws, so control-flow narrowing holds after the call. No `'unreachable'` throw is needed.
- No dedicated unit test (test helper). The 332 refactored sites exercise both branches.

## Before -> after example
```typescript
// Before (commands/start/unit.test.ts:66-71)
const result = await start();
expect(result.success).toBe(false);
if (result.success) throw new Error('unreachable');
expect(result.data.messages[0]).toContain('local.json');

// After
const result = await start();
expectFailure(result);
expect(result.data.messages[0]).toContain('local.json');
```

```typescript
// Before (utils/resolveAuthoringPackage/unit.test.ts:19-29): private copies
function assertSuccess(result: Awaited<ReturnType<typeof resolveAuthoringPackage>>): AuthoringPackageSource {
  expect(result.success).toBe(true);
  if (!result.success) throw new Error(`expected success: ${result.data}`);
  return result.data;
}

// After: the private helpers are deleted; each site does
const result = await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath });
expectSuccess(result);
const resolved = result.data;
// (or the private helpers keep their names but become `expectSuccess(result); return result.data;`, whichever is shorter at that file)
```

## Affected call sites
Each line is `file: count (Lx = the expect line of each pair)`. At every site: `expect(X.success).toBe(true); if (!X.success) throw …` → `expectSuccess(X);`, and `expect(X.success).toBe(false); if (X.success) throw …` → `expectFailure(X);`. Then add `expectSuccess` / `expectFailure` to the file's import from `…/testing` (most files already import from it, or from a sibling testing module).

- src/commands/cancel/unit.test.ts: 9 (L81, L97, L115, L144, L161, L189, L224, L246, L265)
- src/commands/clean/unit.test.ts: 17 (L45, L66, L80, L93, L116, L138, L162, L180, L204, L213, L222, L234, L260, L333, L361, L388, L434)
- src/commands/context-status/unit.test.ts: 9 (L69, L88, L113, L131, L150, L162, L173, L183, L196)
- src/commands/dashboard/unit.test.ts: 5 (L69, L91, L138, L195, L250)
- src/commands/lump-create/unit.test.ts: 9 (L53, L167, L185, L207, L223, L237, L252, L274, L281)
- src/commands/lump-plan/authoringPackages.unit.test.ts: 7 (L138, L167, L183, L198, L217, L222, L290)
- src/commands/lump-plan/followup.unit.test.ts: 6 (L57, L62, L69, L74, L81, L88)
- src/commands/lump-plan/unit.test.ts: 12 (L69, L80, L105, L136, L175, L201, L274, L292, L306, L319, L334, L447)
- src/commands/lump-plan/workflow.unit.test.ts: 3 (L91, L171, L186)
- src/commands/lump-status/unit.test.ts: 7 (L63, L83, L108, L152, L245, L270, L312)
- src/commands/project-setup/unit.test.ts: 1 (L64)
- src/commands/reset-presets/unit.test.ts: 1 (L45)
- src/commands/restart/unit.test.ts: 3 (L73, L85, L108)
- src/commands/run/unit.test.ts: 9 (L91, L165, L174, L187, L204, L295, L403, L455, L473)
- src/commands/setup/testing/general.unit.test.ts: 9 (L142, L149, L225, L273, L352, L399, L427, L436, L498)
- src/commands/start/unit.test.ts: 10 (L59, L70, L80, L104, L117, L142, L160, L176, L195, L204)
- src/commands/transcript/unit.test.ts: 7 (L50, L60, L73, L83, L106, L120, L136)
- src/commands/worker-log/unit.test.ts: 3 (L48, L104, L113)
- src/commands/worker-status/unit.test.ts: 1 (L59)
- src/utils/assertDedicatedWorkerRequired/unit.test.ts: 1 (L9)
- src/utils/assertSharedRunHead/unit.test.ts: 5 (L36, L45, L59, L72, L85)
- src/utils/buildContextStatusRecord/unit.test.ts: 4 (L77, L95, L108, L124)
- src/utils/commandFailure/unit.test.ts: 2 (L15, L25)
- src/utils/commitSharedRunReview/unit.test.ts: 1 (L90)
- src/utils/ensurePresetCommandsInstalled/unit.test.ts: 2 (L98, L494)
- src/utils/expandPrimaryBranches/unit.test.ts: 11 (L52, L75, L96, L117, L138, L159, L180, L212, L232, L307, L339)
- src/utils/getJsConfigFromLumpName/unit.test.ts: 8 (L32, L61, L81, L102, L111, L132, L239, L265)
- src/utils/getProjectName/unit.test.ts: 5 (L81, L92, L103, L158, L192)
- src/utils/getValidatedProjectName/unit.test.ts: 3 (L32, L39, L48)
- src/utils/ignoredJsonSchemaKey/unit.test.ts: 3 (L18, L28, L37)
- src/utils/jsConfigToRunLumpInput/testing/dynamicDiscoveryBranch.unit.test.ts: 2 (L304, L322)
- src/utils/jsConfigToRunLumpInput/testing/general.unit.test.ts: 2 (L402, L412)
- src/utils/jsConfigToRunLumpInput/testing/testHelpers.ts: 2 (L118, L127)
- src/utils/makeGatedGitFns/unit.test.ts: 3 (L51, L78, L152)
- src/utils/planLumpFromJsConfig/unit.test.ts: 27 (L69, L83, L113, L135, L155, L174, L195, L215, L230, L248, L268, L290, L326, L360, L400, L476, L510, L547, L584, L608, L645, L679, L689, L698, L707, L715, L728)
- src/utils/readLocalConfig/unit.test.ts: 31 (L24, L34, L42, L50, L63, L82, L97, L112, L127, L138, L149, L164, L175, L186, L201, L217, L231, L247, L262, L276, L288, L311, L319, L340, L355, L370, L385, L406, L421, L438, L453)
- src/utils/readProjectJson/unit.test.ts: 15 (L31, L46, L65, L73, L91, L103, L112, L120, L133, L141, L149, L171, L179, L188, L196)
- src/utils/readProjectLocalConfig/unit.test.ts: 20 (L43, L51, L60, L68, L78, L144, L152, L167, L180, L188, L194, L202, L219, L251, L262, L273, L291, L316, L327, L335)
- src/utils/resolveAuthoringPackage/unit.test.ts: 2 (L20, L26)
- src/utils/resolveEffectiveDiscoveryBranch/unit.test.ts: 8 (L60, L88, L115, L142, L191, L220, L243, L266)
- src/utils/resolveImportable/unit.test.ts: 6 (L19, L36, L54, L69, L82, L104)
- src/utils/resolveInspectBaseBranch/unit.test.ts: 6 (L57, L73, L89, L105, L121, L138)
- src/utils/retainLumpcodeLogs/unit.test.ts: 1 (L58)
- src/utils/runLumpFromJsConfig/unit.test.ts: 5 (L196, L246, L264, L273, L298)
- src/utils/runLumpFromJsConfig/withWorkspaceLockHooks.unit.test.ts: 1 (L97)
- src/utils/runLumpFromLumpName/unit.test.ts: 2 (L63, L95)
- src/utils/scaffoldLumpcodeProject/unit.test.ts: 2 (L33, L68)
- src/utils/transpileTypeScriptToCachedMjs/authoringPackages.unit.test.ts: 3 (L20, L68, L206)
- src/utils/transpileTypeScriptToCachedMjs/unit.test.ts: 2 (L12, L324)
- src/utils/validateLumpDiscoveryBranchAllowlist/unit.test.ts: 2 (L26, L100)
- src/utils/validateLumpJsConfigFields/unit.test.ts: 2 (L219, L228)
- src/utils/validateLumpcodeProjectRoot/unit.test.ts: 2 (L65, L72)
- src/utils/workspaceFileLock/unit.test.ts: 11 (L85, L95, L141, L171, L205, L217, L237, L282, L292, L393, L533)
- src/utils/workspacePathLock/unit.test.ts: 2 (L28, L39)

Leave lone `if (!x.success) throw new Error(x.data)` lines that have no `expect` before them (about 105, including the production ones in `utils/*/main.ts`) as they are. They are setup guards or production code, not assertions.

## Estimated lines saved
332 pairs × 1 line = 332 lines removed, plus ~8 lines of private helpers in resolveAuthoringPackage/unit.test.ts. Minus about 25 new lines in `testing/expectSuccess.ts` + `index.ts`, and at most one added import line in each file that does not already import from `testing` (≤ 54, most just extend an existing import). **Net ≈ 260–310 lines removed**, and every failed assertion now prints the failure's data.

## Non-goals
- No change to `@lumpcode/core` `Success` / `Failure` or to any production code. Production `throw new Error(x.data)` guards stay.
- No rewrite of assertions that are not this exact adjacent pair (e.g. `expect(result).toEqual({ success: false, … })`, or a lone `if` guard).
- No dedicated unit test for the helper.
- packages/apps/cli only. Other packages (core, recipes) may get the same helper in a separate follow-up.

## Acceptance criteria
- [ ] `packages/apps/cli/src/testing/expectSuccess.ts` exists with `expectSuccess` and `expectFailure` as typed above, and both are exported from `testing/index.ts`
- [ ] All listed call sites refactored. `grep -rn "throw new Error('unreachable')" packages/apps/cli/src` returns no line preceded by its `expect(X.success).toBe(…)`
- [ ] The private `assertSuccess` / `assertFailure` in `utils/resolveAuthoringPackage/unit.test.ts` removed or reduced to the shared helper
- [ ] Meaningful net line reduction across call sites (≈ 260+)
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass, `npm run check-types` and `npm run lint` pass; only packages/apps/cli touched
