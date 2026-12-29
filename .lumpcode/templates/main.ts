import {
  defineConfig,
  type LumpJsConfig,
  type LumpVariables,
  type JsonObject,
  type JsonValue,
  type FinishInput,
  type LumpAgentCommand,
  openPr,
} from 'lumpcode'

import { prCommentsFollowup } from './prCommentsFollowup'

const COMMAND = 'claude-code'
const MODEL = 'opus'
const EFFORT = 'medium'
const OPEN_PR = true
// The claude-code preset defaults to `acceptEdits`, which denies every shell command: the agent
// could not build or test what it wrote. On the worker it runs any command, like Grok Build's `--always-approve`;
// the preset still denies `git commit` and `git push`, which stay with Lumpcode.
const TEMPLATE_AGENT = {
  command: COMMAND,
  model: MODEL,
  extraArgs: ['--effort', EFFORT],
  options: { permissions: { permissionMode: 'bypassPermissions' } },
}

// A worker prepares every worktree before the config loads: `envFiles` copies the .env files and
// `refreshCommand` installs and builds (.lumpcode/project.json). Nothing to prepare here.

type LumpFinish<V extends LumpVariables, RV extends JsonObject, CV extends JsonObject, C extends LumpAgentCommand, P, FR extends JsonValue> =
  NonNullable<LumpJsConfig<V, RV, CV, C, P, FR>['finish']>

function commitSubject(message: string | undefined): string | undefined {
  if (typeof message !== 'string') return undefined
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim()
  return firstLine && firstLine.length > 0 ? firstLine : undefined
}

export function prTitleFromContexts(
  contexts: FinishInput<LumpVariables, JsonObject, JsonObject, unknown>['contexts'],
): string | undefined {
  const subjects = contexts
    .filter((entry) => entry.pushed)
    .map((entry) => commitSubject(entry.result.commitMessage))
    .filter((subject): subject is string => subject !== undefined)
  return subjects.length > 0 ? subjects.join('; ') : undefined
}

async function openBranchPr(input: FinishInput<LumpVariables, JsonObject, JsonObject, unknown>) {
  if (input.branch === undefined) return undefined
  const title = prTitleFromContexts(input.contexts)
  const pr = await openPr({
    provider: 'github',
    branch: input.branch,
    contexts: input.contexts,
    workspacePath: input.workspacePath,
    signal: input.signal,
    ...(title !== undefined ? { title: () => title } : {}),
  })
  if (!pr.succeeded) input.log(`openPr failed: ${pr.error}`)
  return pr
}

/**
 * Opens the pushed branch's PR after the lump's own `finish`, even when that `finish` throws.
 * Returns the lump's `finish` result when it has one, so its `followup` still gets that value;
 * otherwise the PR result.
 */
function withOpenPr<V extends LumpVariables, RV extends JsonObject, CV extends JsonObject, C extends LumpAgentCommand, P, FR extends JsonValue>(
  finish: LumpFinish<V, RV, CV, C, P, FR> | undefined,
): LumpFinish<V, RV, CV, C, P, FR> {
  if (finish === undefined) return async (input) => (await openBranchPr(input)) as FR | undefined
  return async (input) => {
    try {
      return await finish(input)
    } finally {
      await openBranchPr(input)
    }
  }
}

export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = typeof COMMAND,
  P = void,
  FR extends JsonValue = JsonValue,
>(config: LumpJsConfig<V, RV, CV, C, P, FR>): LumpJsConfig<V, RV, CV, C, P, FR> {
  const finish = OPEN_PR ? withOpenPr(config.finish) : config.finish
  const followup =
    config.followup !== undefined
      ? config.followup
      : OPEN_PR
        ? (prCommentsFollowup as LumpJsConfig<V, RV, CV, C, P, FR>['followup'])
        : undefined
  // Model, effort and permissions are Claude Code options: a lump that picks another agent
  // gets none of them.
  const command = config.agent?.command ?? COMMAND
  // `options` layers per top-level key, like call over session over lump: a lump that sets
  // `outputDetail` keeps the template's permissions.
  const agent =
    command === COMMAND
      ? {
          ...TEMPLATE_AGENT,
          ...config.agent,
          options: { ...TEMPLATE_AGENT.options, ...config.agent?.options },
        }
      : { ...config.agent, command }
  // The merge erases `C`; the result keeps it, so `workflow` stays typed by the lump's command.
  return defineConfig<V, RV, CV, V | undefined, LumpAgentCommand, P, FR>(
    { ...config, agent, finish, ...(followup !== undefined ? { followup } : {}) } as LumpJsConfig<V, RV, CV, LumpAgentCommand, P, FR>,
  ) as LumpJsConfig<V, RV, CV, C, P, FR>
}
