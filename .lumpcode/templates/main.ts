import {
  defineConfig,
  type LumpJsConfig,
  type LumpVariables,
  type JsonObject,
} from '@lumpcode/cli-utils'
import { openPrPostTeardown } from '@lumpcode/recipes'

const COMMAND = 'claude-code'
const MODEL = 'claude-opus-5-5'
const EFFORT = 'medium'
const OPEN_PR = true
// The claude-code preset defaults to `acceptEdits`, which denies every shell command: the agent
// could not build or test what it wrote. On the worker it runs any command, like Cursor's `--force`;
// the preset still denies `git commit` and `git push`, which stay with Lumpcode.
const AGENT_PERMISSIONS = { permissionMode: 'bypassPermissions' } as const

// A worker prepares every worktree before the config loads: `envFiles` copies the .env files and
// `refreshCommand` installs and builds (.lumpcode/project.json). Nothing to prepare here.

export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
>(config: LumpJsConfig<V, RV, CV>): LumpJsConfig<V, RV, CV> {
  const teardown =
    config.postTeardownWorkspaceCommand !== undefined
      ? {}
      : {
          postTeardownWorkspaceFn:
            config.postTeardownWorkspaceFn ??
            (OPEN_PR ? openPrPostTeardown({ provider: 'github' }) : undefined),
        }
  // Model, effort and permissions are Claude Code options: a lump that picks another agent
  // gets none of them.
  const agentDefaults =
    (config.command ?? COMMAND) === COMMAND
      ? { model: MODEL, extraArgs: ['--effort', EFFORT], agentPermissions: AGENT_PERMISSIONS }
      : {}
  return defineConfig<V, RV, CV>({
    command: COMMAND,
    ...config,
    lumpVariables: {
      ...agentDefaults,
      ...((config.lumpVariables ?? {}) as Record<string, unknown>),
    } as unknown as V,
    ...teardown,
  })
}
