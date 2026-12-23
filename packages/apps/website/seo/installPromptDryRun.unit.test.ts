import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'esbuild'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const promptPath = join(repoRoot, 'packages/apps/website/app/assets/install-prompt.md')

const parent = mkdtempSync(join(tmpdir(), 'lump-install-prompt-'))
const projectRoot = join(parent, 'scratch')
const remoteDir = join(parent, 'origin.git')
const bundleDir = join(parent, 'bundle')
const globalConfig = join(parent, 'global')
const stubDir = join(parent, 'bin')

function assertUnderTmp(dir: string): void {
  const tmp = resolve(tmpdir())
  const rel = relative(tmp, resolve(dir))
  if (rel.startsWith('..') || rel === '' || resolve(dir) === tmp) {
    throw new Error(`refusing git init outside os.tmpdir(): ${dir}`)
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function write(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

function extractDefineLump(markdown: string): string {
  const blocks = [...markdown.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1] ?? '')
  const source = blocks.find((block) => block.includes('export function defineLump'))
  if (source === undefined) throw new Error('install-prompt.md is missing the defineLump block')
  return source
}

function extractRealLump(markdown: string, check: string): string {
  const blocks = [...markdown.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1] ?? '')
  const source = blocks.find((block) => block.includes('export default defineLump('))
  if (source === undefined) throw new Error('install-prompt.md is missing the real lump block')
  if (!source.includes('<the command the user confirmed>')) {
    throw new Error('the real lump block lost its validation placeholder')
  }
  return source.replace('<the command the user confirmed>', check)
}

function linkPackages(directory: string): void {
  const scope = join(directory, 'node_modules', '@lumpcode')
  mkdirSync(scope, { recursive: true })
  const packages = {
    core: 'packages/core',
    'cli-types': 'packages/apps/cli/cli-types',
    'cli-utils': 'packages/apps/cli/cli-utils',
    recipes: 'packages/recipes',
  }
  for (const [name, rel] of Object.entries(packages)) {
    const target = join(repoRoot, rel)
    const link = join(scope, name)
    if (!existsSync(link)) symlinkSync(target, link)
  }
  // The lump imports `lumpcode`: use this repo's build, never the ambient LUMPCODE_LIBRARY_DIR copy.
  const lumpcodeLink = join(directory, 'node_modules', 'lumpcode')
  if (!existsSync(lumpcodeLink)) symlinkSync(join(repoRoot, 'packages/apps/cli-meta'), lumpcodeLink)
}

function gitStatus(): string {
  return git(projectRoot, ['status', '--porcelain'])
}

type DefineLumpModule = {
  defineLump: (config: Record<string, unknown>) => {
    agent?: { command?: unknown; model?: string }
    steps?: unknown
    workflow?: unknown
    lumpVariables?: Record<string, unknown>
    finish?: (input: Record<string, unknown>) => Promise<unknown>
    followup?: unknown
  }
}

function finishInput(overrides: Record<string, unknown> = {}) {
  const logs: string[] = []
  const input = {
    branch: undefined,
    contexts: [],
    prepareResult: undefined,
    failed: false,
    lumpVariables: {},
    projectRoot,
    workspacePath: projectRoot,
    log: (message: string) => logs.push(message),
    signal: new AbortController().signal,
    ...overrides,
  }
  return { input, logs }
}

function abortedSignal(): AbortSignal {
  const controller = new AbortController()
  controller.abort()
  return controller.signal
}

const PUSHED_BRANCH = { name: 'lump/noteHello/hello', baseBranch: 'main' }

let defineLumpModule: DefineLumpModule
let head: string

beforeAll(async () => {
  assertUnderTmp(projectRoot)
  assertUnderTmp(remoteDir)
  mkdirSync(projectRoot, { recursive: true })
  mkdirSync(remoteDir, { recursive: true })
  git(remoteDir, ['init', '--bare', '-b', 'main'])
  git(projectRoot, ['init', '-b', 'main'])
  git(projectRoot, ['config', 'user.email', 'test@test.com'])
  git(projectRoot, ['config', 'user.name', 'Test'])

  const template = extractDefineLump(readFileSync(promptPath, 'utf8'))
  write(join(projectRoot, '.lumpcode/templates/main.ts'), template)
  write(
    join(projectRoot, '.lumpcode/project.json'),
    `${JSON.stringify({ projectName: 'scratch', primaryBranch: 'main' }, null, 2)}\n`,
  )
  write(join(projectRoot, '.lumpcode/local.json'), `${JSON.stringify({ mode: 'shared' }, null, 2)}\n`)
  write(
    join(projectRoot, '.gitignore'),
    'node_modules\n.lumpcode/.cache/\n',
  )
  write(
    join(projectRoot, 'package.json'),
    `${JSON.stringify({ name: 'scratch', private: true, scripts: { test: 'node --check src/hello.ts' } }, null, 2)}\n`,
  )
  write(join(projectRoot, 'src/hello.ts'), 'export function hello(): string {\n  return \'hello\'\n}\n')
  write(join(projectRoot, '.env'), 'ROOT=1\n')
  write(join(projectRoot, 'src/.env.local'), 'from-project\n')
  write(join(projectRoot, 'config/.env.production'), 'prod=1\n')
  write(join(projectRoot, '.env.backup'), 'backup=1\n')
  write(join(projectRoot, 'notes.env'), 'nope\n')
  write(join(projectRoot, '.environment'), 'nope\n')
  write(join(projectRoot, 'node_modules/.env'), 'secret\n')
  write(join(projectRoot, '.lumpcode/.env'), 'skip-lumpcode\n')
  write(join(projectRoot, '.worktrees/foo/.env'), 'skip-worktree\n')
  write(
    join(projectRoot, '.lumpcode/lumps/noteHello/config.ts'),
    extractRealLump(readFileSync(promptPath, 'utf8'), 'npm test'),
  )

  git(projectRoot, ['add', '.gitignore', 'package.json', 'src/hello.ts', '.env', 'src/.env.local', 'config/.env.production', '.env.backup', 'notes.env', '.environment', '.lumpcode', '.worktrees'])
  git(projectRoot, ['commit', '-m', 'init'])
  git(projectRoot, ['remote', 'add', 'origin', remoteDir])
  git(projectRoot, ['push', '-u', 'origin', 'main'])
  git(projectRoot, ['remote', 'set-head', 'origin', 'main'])
  head = git(projectRoot, ['rev-parse', 'HEAD'])

  linkPackages(projectRoot)
  linkPackages(bundleDir)
  write(
    join(stubDir, 'grok'),
    '#!/bin/sh\nprintf \'unexpected: %s\\n\' "$*" >&2\nexit 1\n',
  )
  execFileSync('chmod', ['+x', join(stubDir, 'grok')])

  const outfile = join(bundleDir, 'defineLump.mjs')
  await build({
    absWorkingDir: projectRoot,
    bundle: true,
    entryPoints: [join(projectRoot, '.lumpcode/templates/main.ts')],
    format: 'esm',
    packages: 'external',
    platform: 'node',
    target: 'node22',
    outfile,
  })
  defineLumpModule = (await import(pathToFileURL(outfile).href)) as DefineLumpModule
})

afterAll(() => {
  rmSync(parent, { recursive: true, force: true })
})

describe('defineLump from the runbook', () => {
  it('injects agent.command, keeps the agent default model, and does not inject validation', () => {
    const workflow = async () => undefined
    const config = defineLumpModule.defineLump({
      contexts: [{ name: 'one', variables: { FILE: 'src/hello.ts' } }],
      workflow,
    })
    expect(config.agent).toEqual({ command: 'claude-code' })
    expect(config.lumpVariables).toBeUndefined()
    expect(config.workflow).toBe(workflow)
    expect(config.steps).toBeUndefined()
    expect(config).not.toHaveProperty('postTeardownWorkspaceFn')
    expect(config.finish).toEqual(expect.any(Function))
  })

  it('passes lumpVariables through unchanged and lets the caller agent win', () => {
    const config = defineLumpModule.defineLump({
      agent: { command: 'copilot', model: 'other' },
      lumpVariables: { model: 'x', outputDetail: 'quiet' },
      contexts: [{ name: 'one', variables: { FILE: 'src/hello.ts' } }],
      workflow: async () => undefined,
    })
    expect(config.agent).toEqual({ command: 'copilot', model: 'other' })
    expect(config.lumpVariables).toEqual({ model: 'x', outputDetail: 'quiet' })
  })

  it('keeps a partial lumpVariables bag', () => {
    const config = defineLumpModule.defineLump({
      lumpVariables: { outputDetail: 'quiet' },
      contexts: [{ name: 'one', variables: { FILE: 'src/hello.ts' } }],
      workflow: async () => undefined,
    })
    expect(config.lumpVariables).toEqual({ outputDetail: 'quiet' })
  })

  it('opens the PR in finish only when a branch was pushed, and returns its result without a lump finish', async () => {
    const { finish } = defineLumpModule.defineLump({
      contexts: [{ name: 'one', variables: {} }],
      workflow: async () => undefined,
    })
    if (finish === undefined) throw new Error('finish was not injected')
    const notPushed = finishInput()
    await expect(finish(notPushed.input)).resolves.toBeUndefined()
    expect(notPushed.logs).toEqual([])

    // An aborted signal stops openPr before it reaches `gh`.
    const pushed = finishInput({ branch: PUSHED_BRANCH, signal: abortedSignal() })
    await expect(finish(pushed.input)).resolves.toEqual({ succeeded: false, error: 'openPr aborted' })
    expect(pushed.logs).toEqual(['openPr failed: openPr aborted'])
  })

  it("runs the lump's own finish first, keeps its result, and leaves its followup untouched", async () => {
    const calls: unknown[] = []
    const followup = async () => undefined
    const config = defineLumpModule.defineLump({
      contexts: [{ name: 'one', variables: {} }],
      workflow: async () => undefined,
      finish: (input: { branch?: { name: string } }) => {
        calls.push(input.branch?.name)
        return { mine: true }
      },
      followup,
    })
    expect(config.followup).toBe(followup)
    if (config.finish === undefined) throw new Error('finish was dropped')
    const pushed = finishInput({ branch: PUSHED_BRANCH, signal: abortedSignal() })
    await expect(config.finish(pushed.input)).resolves.toEqual({ mine: true })
    expect(pushed.logs).toEqual(['openPr failed: openPr aborted'])
    await expect(config.finish(finishInput().input)).resolves.toEqual({ mine: true })
    expect(calls).toEqual(['lump/noteHello/hello', undefined])
  })

  it('leaves worktree preparation to project.json, without git changes', async () => {
    const before = gitStatus()
    const config = defineLumpModule.defineLump({
      contexts: [{ name: 'one', variables: {} }],
      workflow: async () => undefined,
    })
    expect(extractDefineLump(readFileSync(promptPath, 'utf8'))).not.toContain('npm ci')
    expect(gitStatus()).toBe(before)
    expect(git(projectRoot, ['rev-parse', 'HEAD'])).toBe(head)
  })

  it('passes finish through unchanged when pull requests are off', async () => {
    const source = extractDefineLump(readFileSync(promptPath, 'utf8')).replace(
      'const OPEN_PR = true',
      'const OPEN_PR = false',
    )
    const outfile = join(bundleDir, 'defineLump-no-pr.mjs')
    const entry = join(bundleDir, 'main-no-pr.ts')
    write(entry, source)
    await build({
      absWorkingDir: bundleDir,
      bundle: true,
      entryPoints: [entry],
      format: 'esm',
      packages: 'external',
      platform: 'node',
      target: 'node22',
      outfile,
    })
    const off = (await import(pathToFileURL(outfile).href)) as DefineLumpModule
    const config = off.defineLump({
      contexts: [{ name: 'one', variables: {} }],
      workflow: async () => undefined,
    })
    expect(config.finish).toBeUndefined()
    expect(config.steps).toBeUndefined()
    const ownFinish = () => undefined
    expect(off.defineLump({ contexts: [], workflow: async () => undefined, finish: ownFinish }).finish).toBe(ownFinish)
  })
})

type FakeResult = { output: string; succeeded: boolean; exitCode: number | null; timedOut: boolean }
type LumpModule = {
  default: {
    workflow?: (
      input: Record<string, unknown>,
    ) => Promise<{ succeeded?: boolean; push?: boolean; message?: string } | void>
  }
}

function fakeResult(succeeded: boolean, output = ''): FakeResult {
  return { output, succeeded, exitCode: succeeded ? 0 : 1, timedOut: false }
}

async function loadRealLump(): Promise<LumpModule> {
  const outfile = join(bundleDir, 'noteHello.mjs')
  await build({
    absWorkingDir: projectRoot,
    bundle: true,
    entryPoints: [join(projectRoot, '.lumpcode/lumps/noteHello/config.ts')],
    format: 'esm',
    packages: 'external',
    platform: 'node',
    target: 'node22',
    outfile,
  })
  return (await import(pathToFileURL(outfile).href)) as LumpModule
}

function runRealLump(lump: LumpModule, checks: boolean[]) {
  const prompts: string[] = []
  const commands: unknown[] = []
  const session = {
    command: 'claude-code',
    sessionId: 'fake-chat',
    prompt: async (text: string) => {
      prompts.push(text)
      return fakeResult(true)
    },
  }
  const agent = { session: async () => session, prompt: session.prompt }
  const shell = async (command: unknown) => {
    commands.push(command)
    return fakeResult(checks.shift() ?? false, 'red output')
  }
  const workflow = lump.default.workflow
  if (workflow === undefined) throw new Error('the real lump has no workflow')
  const result = workflow({
    context: { name: 'hello', variables: { FILE: 'src/hello.ts' } },
    lumpVariables: {},
    projectRoot,
    workspacePath: projectRoot,
    signal: new AbortController().signal,
    agent,
    shell,
    log: () => undefined,
  })
  return { result, prompts, commands }
}

describe('the real lump from the runbook', () => {
  it('prompts with the context file, then fixes until the confirmed check is green', async () => {
    const lump = await loadRealLump()
    const green = runRealLump(lump, [false, true])
    expect(await green.result).toMatchObject({ succeeded: true })
    expect(green.prompts[0]).toContain('@src/hello.ts')
    expect(green.prompts).toHaveLength(2)
    expect(green.prompts[1]).toContain('red output')
    expect(green.commands).toEqual(['npm test', 'npm test'])

    const red = runRealLump(lump, [])
    expect(await red.result).toMatchObject({ succeeded: false })
    expect(red.commands).toHaveLength(4)
    expect(git(projectRoot, ['rev-parse', 'HEAD'])).toBe(head)
  })
})

describe('lump-plan dry run', () => {
  it('plans the real lump as a workflow with its contexts', async () => {
    const realSource = readFileSync(join(projectRoot, '.lumpcode/lumps/noteHello/config.ts'), 'utf8')
    expect(realSource).toContain("check: 'npm test'")
    expect(realSource).toContain('retryUntilGreen')
    expect(realSource).toContain('async workflow(')

    const { planLumpFromJsConfig } = await import(
      '../../cli/src/utils/planLumpFromJsConfig/main.ts'
    )
    const previousPath = process.env.PATH
    process.env.PATH = `${stubDir}${delimiter}${previousPath ?? ''}`
    try {
      const real = await planLumpFromJsConfig({
        lumpName: 'noteHello',
        localConfigFolderPath: join(projectRoot, '.lumpcode'),
        globalConfigFolderPath: globalConfig,
        projectRoot,
        depth: 'contexts',
      })
      expect(real.success, real.success ? '' : String(real.data)).toBe(true)
      if (!real.success) return
      expect(real.data).not.toHaveProperty('run')
      expect(real.data.contexts?.map((context) => context.name)).toEqual(['hello'])
      expect(real.data.contexts?.[0]?.variables).toEqual({ FILE: 'src/hello.ts' })
    } finally {
      process.env.PATH = previousPath
    }

    expect(git(projectRoot, ['rev-parse', 'HEAD'])).toBe(head)
  })
})
