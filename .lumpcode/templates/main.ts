import {
  defineConfig,
  type LumpJsConfig,
  type LumpVariables,
  type JsonObject,
  type LumpAgentCommand,
} from '@lumpcode/cli-utils'
import { openPrPostTeardown } from '@lumpcode/recipes'

const COMMAND = 'claude-code'
const MODEL = 'claude-opus-5-5'
const EFFORT = 'medium'
const OPEN_PR = true
// The claude-code preset defaults to `acceptEdits`, which denies every shell command: the agent
// could not build or test what it wrote. On the worker it runs any command, like Cursor's `--force`;
// the preset still denies `git commit` and `git push`, which stay with Lumpcode.
const TEMPLATE_AGENT = {
  command: COMMAND,
  model: MODEL,
  extraArgs: ['--effort', EFFORT],
  options: { permissions: { permissionMode: 'bypassPermissions' } },
}

// A worker prepares every worktree before the config loads: `envFiles` copies the .env files and
// `refreshCommand` installs and builds (.lumpcode/project.json). Nothing to prepare here.

export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = typeof COMMAND,
>(config: LumpJsConfig<V, RV, CV, C>): LumpJsConfig<V, RV, CV, C> {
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
  return defineConfig<V, RV, CV>({ ...config, agent, ...teardown } as LumpJsConfig<V, RV, CV>) as LumpJsConfig<V, RV, CV, C>
}
