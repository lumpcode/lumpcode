# Types

Contexts, workflow, agent and hook shapes for `config.ts`. Each function field is a function, inline or imported in `config.ts`.

`Maybe<T>` is `T | null | undefined`. `MaybePromise<T>` is `T | Promise<T>`. Prefer `defineConfig` from `lumpcode`: it infers `V` (`lumpVariables`), `CV` (the context variables, from `contexts`) and the agent options (from `agent.command`). Set them by hand with `defineConfig<V, RV, CV>`: `RV` types the workflow result's `variables`.

## Data

```ts context.ts
interface Context<CV extends JsonObject = JsonObject> {
  name: string // ^[a-zA-Z0-9_-]+$, unique, no /
  variables: CV // any JSON values, validated when contexts returns
  options?: { priority?: number; dependsOnContexts?: string[] }
}

interface CodeBasePath {
  isDir: boolean
  path: string // / separators, project-relative
}

type ContextStatus = 'toDo' | 'branchPushed' | 'finished'

interface ContextStatusRecordItem {
  status: ContextStatus
  contextName: string
  branchName: string
  commitMessage: string
}
```

`dependsOnContexts`: same-lump `name`, or `otherLump/contextName`. Must be **finished**.

## Contexts

```ts contexts.ts
interface ContextsInput<V = LumpVariables> {
  projectRoot: string // the tree the config was loaded from
  discoveryBranch: string
  lumpVariables: V
  trigger: 'cron' | 'run'
  files(): Promise<CodeBasePath[]> // repo walk on the first call only, then cached
}

type ContextsFn<CV extends JsonObject = JsonObject, V = LumpVariables> = (
  input: ContextsInput<V>,
) => MaybePromise<Context<CV>[]>

type Contexts<CV extends JsonObject = JsonObject, V = LumpVariables> = Context<CV>[] | ContextsFn<CV, V>
```

`matchFiles(match)` and `fromPathTemplate(template, { options })` return a `ContextsFn`. Usage: [Contexts](../author/contexts.md).

## Workflow

```ts workflow.ts
type PrepareFn<V = LumpVariables, CV extends JsonObject = JsonObject, P = void> = (
  input: PrepareInput<V, CV>,
) => MaybePromise<P>

interface PrepareInput<V = LumpVariables, CV extends JsonObject = JsonObject> {
  contexts: readonly Context<CV>[]
  lumpVariables: V
  projectRoot: string
  workspacePath: string // the branch workspace
  shell: Shell
  log: (message: string) => void
  signal: AbortSignal // bound to run signal and timeoutMillis
}

type WorkflowFn<V = LumpVariables, RV extends JsonObject = JsonObject, CV extends JsonObject = JsonObject, AO extends JsonObject = JsonObject, P = void> = (
  input: WorkflowInput<V, CV, AO, P>,
) => Promise<WorkflowResult<RV> | void>

interface WorkflowInput<V = LumpVariables, CV extends JsonObject = JsonObject, AO extends JsonObject = JsonObject, P = void> {
  context: Context<CV>
  lumpVariables: V
  projectRoot: string
  workspacePath: string // the branch workspace
  prepareResult: P // value returned by prepare() for this batch
  signal: AbortSignal // read-only; aborts on stop or timeout
  agent: Agent<AO>
  shell: Shell
  log: (message: string) => void // run log and transcript
  git: Git // fetch, commit, and push to another branch
}

type FinishFn<V = LumpVariables, RV extends JsonObject = JsonObject, CV extends JsonObject = JsonObject, P = void, FR extends JsonValue = JsonValue> = (
  input: FinishInput<V, RV, CV, P>,
) => MaybePromise<FR | undefined | void>

interface FinishBranch {
  readonly name: string
  readonly baseBranch: string
}

interface FinishContext<CV extends JsonObject = JsonObject, RV extends JsonObject = JsonObject> {
  context: Context<CV>
  result: { succeeded: boolean; push: boolean; message?: string; commitMessage?: string; variables?: RV }
  pushed: boolean // true when this context committed and the branch push succeeded
}

interface FinishInput<V = LumpVariables, RV extends JsonObject = JsonObject, CV extends JsonObject = JsonObject, P = void> {
  branch: FinishBranch | undefined // undefined when nothing pushed, push failed, or shared mode
  contexts: readonly FinishContext<CV, RV>[]
  prepareResult: P
  failed: boolean // true when any context threw/aborted or commit/discard/push failed
  lumpVariables: V
  projectRoot: string
  workspacePath: string
  shell: Shell
  log: (message: string) => void
  signal: AbortSignal // bound to finishTimeoutMillis (default 5 min), independent of run abort
}

interface WorkflowResult<RV extends JsonObject = JsonObject> {
  succeeded?: boolean // default true; false still pushes, marked failing
  push?: boolean // default true; false: this context only, discarded and kept toDo (ignored in shared mode)
  message?: string
  commitMessage?: string // the context commit's subject (and body); LUMP: is appended as a trailer
  variables?: RV // the context's trace: history and contextResults
}

// LumpJsConfig.commitMessage: used when the workflow returned no commitMessage
type LumpCommitMessageFn<V, RV, CV> = (input: {
  lumpName: LumpName
  context: Context<CV>
  lumpVariables: V
  baseBranch: BranchName
  result: { succeeded: boolean; push: boolean; message?: string; variables?: RV }
}) => string

// AO: AgentOptionsOf<typeof agent.command>, the options of the lump's default command
interface Agent<AO extends JsonObject = JsonObject> {
  // a module or command function types Options; a tag gives JsonObject unless you pass one
  session<Options>(command: AgentCommand, options?: SessionOptions<Options>): Promise<AgentSession<Options>>
  session(options?: SessionOptions<AO>): Promise<AgentSession<AO>> // agent.command
  prompt(text: string, options?: PromptOptions<AO>): Promise<AgentResult> // agent.command, default session
  prompt<T>(text: string, options: PromptOptions<AO> & { answerFormat: AnswerFormat }): Promise<AgentResult<T>> // T: the schema's type
}

interface AgentSession<Options extends JsonObject = JsonObject> {
  readonly command: string // preset tag, or the command function's commandName
  readonly sessionId: string // the agent's id; a 'context' session cleaned up mid-run continues under a new one
  readonly name: string | undefined // undefined: anonymous
  readonly lifespan: 'ephemeral' | 'context'
  readonly resumed: boolean // true: picked up from an earlier run of the context
  prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>
  prompt<T>(text: string, options: PromptOptions<Options> & { answerFormat: AnswerFormat }): Promise<AgentResult<T>>
  delete(): Promise<void> // the record and the agent's data, now
}

type AgentCommand = string | AgentCommandModule | AgentCommandFn // a tag, a module, or its command

interface PromptOptions<Options extends JsonObject = JsonObject> {
  model?: string // overrides the session's, then agent.model
  extraArgs?: string[] // overrides the session's, then agent.extraArgs
  options?: Partial<Options> // per top-level key, e.g. { permissions, outputDetail } for a preset
  timeoutMillis?: number // this call only
  label?: string // transcript and history; default: first prompt line
  answerFormat?: AnswerFormat // this call only: the answer must be JSON matching this schema
}

// a plain JSON Schema or a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType)
type AnswerFormat = JsonObject | StandardJsonSchema | { schema: JsonObject | StandardJsonSchema; retries?: number } // retries default 2

interface StandardJsonSchema<T = unknown> {
  '~standard': { version: 1; validate(value: unknown): ...; jsonSchema: { input(options: { target: 'draft-2020-12' }): Record<string, unknown> } }
}

// every PromptOptions key but answerFormat, which is call-only
interface SessionOptions<Options extends JsonObject = JsonObject> extends Omit<PromptOptions<Options>, 'answerFormat'> {
  name?: string // get or create; 'default' is agent.prompt()'s session. Omitted: a new anonymous session
  lifespan?: 'ephemeral' | 'context' // needs name; applies at creation; default 'ephemeral'
  maxIdleDays?: number // 'context' only; default 30
  fresh?: boolean // needs name; delete any session with this name first
}

type AgentResult<T = string> =
  // output: the final answer when the command extracts one, else stdout and stderr together; with answerFormat, the validated value
  | { output: T; succeeded: true; exitCode: number | null; timedOut: false }
  // output: the raw last answer; error: why it did not match answerFormat
  | { output: string; error?: string; succeeded: false; exitCode: number | null; timedOut: boolean }

interface Shell {
  (command: string | CommandDescriptor, options?: ShellOptions): Promise<ShellResult>
}

interface ShellOptions {
  cwd?: string // default: workspacePath
  env?: Record<string, string> // merged over process.env
  timeoutMillis?: number // this call only
  label?: string // default: the command text
}

interface ShellResult {
  output: string // stdout and stderr together
  succeeded: boolean // exit 0 and not timed out
  exitCode: number | null // null on timeout or signal
  timedOut: boolean
}

type CommandDescriptor = {
  executable: string
  args: string[]
  env?: Record<string, string>
  cleanup?: () => MaybePromise<void> // runs once the process settles, whatever the outcome; a throw is logged
}
type JsonObject = { [key: string]: JsonValue } // JsonValue: string, number, boolean, null, arrays, objects
```

Options layer: the lump's `agent`, then the session, then the call. A string `command` runs with `sh -c`. Neither `agent` nor `shell` throws on a failed call. Usage: [Write a workflow](../author/workflows.md).

## Followup

```ts followup.ts
type FollowupFn<V = LumpVariables, RV extends JsonObject = JsonObject, CV extends JsonObject = JsonObject, AO extends JsonObject = JsonObject, FR extends JsonValue = JsonValue> = (
  input: FollowupInput<V, RV, CV, AO, FR>,
) => Promise<void> // register listeners, then return within 5 minutes

interface FollowupInput<V = LumpVariables, RV extends JsonObject = JsonObject, CV extends JsonObject = JsonObject, AO extends JsonObject = JsonObject, FR extends JsonValue = JsonValue> {
  branch: FollowupBranch | undefined // undefined when the run pushed nothing
  contexts: FollowupContexts<CV, RV, AO>
  finishResult: FR | undefined // JSON value returned by finish(); undefined when omitted or failed
  lumpVariables: V
  projectRoot: string
  workspacePath: string // the run's worktree, handed over
  shell: Shell
  log: (message: string) => void // appended to the run's transcript
  lock<T>(fn: () => Promise<T>): Promise<T> // exclusive, reentrant
  git: Git<FollowupContext<CV, RV, AO>> // push() defaults to the pushed branch
  once<T extends JsonValue>(fn: () => MaybePromise<T>, key?: string): Promise<T> // kept across restarts
  state: FollowupState
  close(): Promise<void> // resolves at once; cleanup runs after followup returns
  onClose(handler: (input: { reason: 'merged' | 'branchDeleted' | 'closed' }) => MaybePromise<void>): void
}

interface FollowupBranch extends FinishBranch {
  isClosed(): Promise<boolean> // true once a close is requested or detected
}

interface FollowupContext<CV extends JsonObject = JsonObject, RV extends JsonObject = JsonObject> {
  context: Context<CV>
  result: { succeeded: boolean; push: boolean; message?: string; commitMessage?: string; variables?: RV } // the workflow's return, normalized
  pushed: boolean // false: the workflow returned push: false
  agent: Agent // bound to this context
}

interface FollowupContexts<CV, RV> extends ReadonlyArray<FollowupContext<CV, RV>> {
  ofCommit(sha: string): Promise<FollowupContext<CV, RV> | undefined>
}

interface FollowupState {
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>
  set(key: string, value: JsonValue): Promise<void>
  delete(key: string): Promise<void>
}

interface Git<C = never> {
  fetch(refs?: string[]): Promise<void>
  commit(input: { message: string; context?: C }): Promise<{ committed: boolean }>
  push(input?: { to?: string; force?: boolean }): Promise<void>
}
```

Usage: [Write a followup](../author/followups.md).

## Agent

```ts agent.ts
interface LumpAgentConfig<C extends LumpAgentCommand = LumpAgentCommand> {
  command?: C // a tag or an imported AgentCommandModule
  model?: string
  extraArgs?: string[]
  options?: Partial<AgentOptionsOf<C>>
}

type LumpAgentCommand = string | AgentCommandModule

// a module gives its Options; a shipped tag its <Preset>PresetOptions; any other tag JsonObject
type AgentOptionsOf<C> = /* … */
```

`agent.prompt()` and `agent.session()` without a command are typed by `AgentOptionsOf<C>` of the lump's `agent.command`. Usage: [Agents](../author/agents.md#model-and-permissions).

## Command

`AgentCommandFn` is the `command` of a command module. It turns one `agent.prompt()` call into the process to run.

```ts command.ts
type AgentCommandFn<Options extends JsonObject = JsonObject> = (
  input: AgentCommandInput<Options>,
) => MaybePromise<CommandDescriptor | null | undefined | void>

interface AgentCommandInput<Options extends JsonObject = JsonObject> {
  prompt: string
  sessionId: string // always given
  model?: string // layered: the call, the session, agent.model
  extraArgs?: string[] // layered like model
  options: Partial<Options> // layered per top-level key; {} when none is set
  answerSchema?: JsonObject // the prompt's answerFormat as JSON Schema: pass it to the harness or append it to the prompt
  context: Context
  lumpVariables: LumpVariables
  projectRoot: string
  workspacePath: string
}
```

`agent.command` is a tag or an `AgentCommandModule`; a session also takes an `AgentCommandFn`. Return `{ executable, args }` to run; `null` / `undefined` / nothing to **skip** (no process). `keepHistory` is not written for a skip.

## Lifecycle

```ts lifecycle.ts
type DisabledFn = () => MaybePromise<boolean>
```

`prepare`, `finish` and `followup`: [lump config](lump.md). No `setupWorkspaceFn` / `teardownWorkspaceFn` / `gitCommitMessageFn` or branch-name function in lump config.

## Command module

A module file exports the fields of `AgentCommandModule` by name.

```ts module.ts
interface AgentCommandModule<Options extends JsonObject = JsonObject> {
  command: AgentCommandFn<Options>
  createSession?: (input: {
    lumpVariables: LumpVariables
    model?: string
    workspacePath: string
  }) => Promise<string>
  sessionExists?: (input: { sessionId: string; workspacePath: string }) => Promise<boolean> // absent: never resumed
  deleteSession?: (input: { sessionId: string; workspacePath: string }) => Promise<void> // absent: data left, logged
  extractAnswer?: ExtractAnswerFn // absent: prompt() returns raw output
}

type ExtractAnswerInput = { stdout: string; stderr: string }
/** A succeeded prompt's final answer, for AgentResult.output; undefined keeps the raw output. */
type ExtractAnswerFn = (input: ExtractAnswerInput) => string | undefined
```

`Options` types the `options` a call passes and `command` reads. Each preset's is exported from `lumpcode` as `<Preset>PresetOptions` (`ClaudeCodePresetOptions`, …): `{ permissions?, outputDetail? }`. `command` receives the prompt's `sessionId`. Use that id as the chat. `createSession` creates every session, the default one of `agent.prompt()` included. A module without `createSession` still runs; Lumpcode supplies a UUID. A module that still exports `setup` or `teardown` fails to load. `sessionExists` and `deleteSession`: [Custom command module](../author/agents.md#custom-command-module).

`defineCommand<Options>` / `defineCommandModule<Options>` from `lumpcode`. Preset option bags: [agents](../author/agents.md).
