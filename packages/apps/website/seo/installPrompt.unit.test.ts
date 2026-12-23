import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { generateSeoFiles } from './generateSeoFiles'

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(websiteRoot, '../../..')

function readRepo(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8')
}

function readWebsite(path: string): string {
  return readFileSync(join(websiteRoot, path), 'utf8')
}

function section(markdown: string, start: string, end: string): string {
  const from = markdown.indexOf(start)
  const to = markdown.indexOf(end, from + start.length)
  expect(from, start).toBeGreaterThanOrEqual(0)
  expect(to, end).toBeGreaterThan(from)
  return markdown.slice(from, to)
}

/** The ts fences that export a lump: a top-level `command:` there is a removed field. */
function lumpBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1] ?? '').filter((b) => b.includes('export default'))
}

describe('install prompt asset', () => {
  const prompt = readWebsite('app/assets/install-prompt.md')

  it('covers the runbook contract', () => {
    const required = [
      'git repository root',
      'git remote get-url origin',
      'Node.js is 22',
      'npm i -g lumpcode',
      'npx skills add lumpcode/skills -y',
      'https://github.com/lumpcode/skills',
      'https://www.lumpcode.com/llms.txt',
      'git symbolic-ref refs/remotes/origin/HEAD',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      '`grok` → `grok`',
      'Suggest `auto` for `copilot`.',
      "const COMMAND = 'claude-code'",
      'claude-code',
      'gh auth status',
      '**Agent tag.**',
      '**Model.**',
      '**GitHub PRs.**',
      '**Worker path.**',
      '**Real first lump.**',
      '**Validation.**',
      'lumpcode project-setup',
      '.lumpcode/groups/global.json',
      'groupConfig.schema.json',
      '"refreshCommand": "<REFRESH_COMMAND>"',
      '"envFiles": [".env", ".env.*", "**/.env"]',
      'export function defineLump',
      'openPr({',
      'npm ci',
      'pnpm install',
      'yarn install',
      'bun install',
      'lumpcode lump-create',
      'lumpcode lump-plan <name> --contexts',
      'Proceed to commit the setup on a `lumpcode/setup` branch',
      'git switch -c lumpcode/setup',
      'git push -u origin lumpcode/setup',
      'git clone --branch lumpcode/setup <origin-url> <workerPath>',
      '"mode": "shared"',
      'gh pr create --base <primary> --head lumpcode/setup',
      'Never merge the setup pull request yourself',
      'git cat-file -e origin/<primary>:.lumpcode/lumps/<name>/config.ts',
      'Never use `git add -A`',
      '"mode": "dedicated"',
      '"maxParallelRun": 1',
      'lumpcode run <name> --json',
      'git push origin --delete lumpcode/setup',
      'lumpcode start',
      'lumpcode worker-status',
      'lumpcode dashboard',
      'lumpcode transcript --lumpName <name>',
      'async workflow(',
      'requireArtifact',
      'node_modules',
      'Never force-push',
      'git reset --hard',
      'git clean',
      'https://www.lumpcode.com/install-prompt.md',
    ]
    for (const phrase of required) {
      expect(prompt, phrase).toContain(phrase)
    }
  })

  it('prepares worktrees in project.json and starts a worker that has a group', () => {
    expect(prompt).not.toContain('workspaceStrategy')
    expect(prompt).not.toContain('daemon')
    expect(prompt).not.toContain('copyEnvFiles')
    const start = section(prompt, '## Step 11:', '## Step 12:')
    expect(start).toContain('.lumpcode/groups/')
    expect(start.indexOf('.lumpcode/groups/')).toBeLessThan(start.indexOf('lumpcode start'))
  })

  it('wraps the real lump in its validation loop', () => {
    const real = section(prompt, '## Step 6: Real first lump', '## Step 7:')
    expect(real).toContain('retryUntilGreen')
    expect(real).toContain('async workflow(')
    expect(real).toContain('requireArtifact')
    expect(real).toContain('context.variables.FILE')
  })

  it('rewrites a lump-create workflow stub, not a prompt stub', () => {
    const real = section(prompt, '## Step 6: Real first lump', '## Step 7:')
    expect(real).toContain('The stub is already a `workflow`')
    expect(real).not.toContain('stub `prompt`')
    expect(real).not.toContain("baseBranch: 'main'")
  })

  it('writes the real lump as a workflow, with no steps APIs', () => {
    for (const stepsApi of ['requireArtifactStep', 'retryUntilGreenSteps', 'shellCommand', 'promptTemplate', 'validationCommandFn', '__VALIDATION_FAILED__', '--prompts']) {
      expect(prompt, stepsApi).not.toContain(stepsApi)
    }
  })

  it('never pushes to the primary branch and drops the smoke lump', () => {
    const pushes = [...prompt.matchAll(/git push[^\n`]*/g)].map((match) => match[0])
    expect(pushes.length).toBeGreaterThan(0)
    for (const push of pushes) {
      expect(push, push).not.toMatch(/<primary>|\bmain\b|\bmaster\b/)
    }
    expect(prompt).toContain('Never push to the primary branch')
    expect(prompt.toLowerCase()).not.toContain('smoke')
  })

  it('shows the lean lump config: agent, contexts, fromPathTemplate (docs)', () => {
    expect(section(prompt, 'export function defineLump', '```')).toContain('agent: { ...TEMPLATE_AGENT, ...config.agent }')
    for (const marker of ['contexts: fromPathTemplate(', "from 'lumpcode'"]) expect(prompt, marker).toContain(marker)
    for (const removed of ['postSetupWorkspace', 'contextListJson', 'getContextListFn']) expect(prompt, removed).not.toContain(removed)
    expect(lumpBlocks(prompt).join('\n')).not.toMatch(/^ {2}command:/m)
  })

  it('tests the lump in the worker clone before the merge, and starts the worker after it', () => {
    const order = [
      '## Step 7: Setup branch',
      '## Step 8: Worker clone',
      '## Step 9: Test the lump in the worker clone',
      '## Step 10: Setup pull request',
      '## Step 11: Start the worker',
    ].map((heading) => prompt.indexOf(heading))
    for (const at of order) expect(at).toBeGreaterThan(-1)
    expect([...order].sort((x, y) => x - y)).toEqual(order)
    const test = section(prompt, '## Step 9:', '## Step 10:')
    expect(test).toContain('Nothing is committed and nothing is pushed')
    const start = section(prompt, '## Step 11:', '## Step 12:')
    expect(start).toContain('"mode": "dedicated"')
    expect(start.indexOf('git cat-file -e')).toBeLessThan(start.indexOf('lumpcode start'))
  })
})

describe('landing install CTA', () => {
  const page = readWebsite('app/pages/index.vue')
  const button = readWebsite('app/components/CopySetupPrompt.vue')

  it('copies the runbook with a polite status that resets', () => {
    expect(button).toContain('Copy setup prompt')
    expect(button).toContain('Copy failed')
    expect(button).toContain('navigator.clipboard.writeText(installPrompt)')
    expect(button).toContain('aria-live="polite"')
    expect(button).toContain('1600')
  })

  it('sits in the hero below Get started and View on GitHub', () => {
    const hero = page.slice(page.indexOf('hero-actions'), page.indexOf('hero-visual'))
    const copyAt = hero.indexOf('<CopySetupPrompt />')
    const startAt = hero.indexOf('Get started')
    const githubAt = hero.indexOf('View on GitHub')
    expect(startAt).toBeGreaterThan(-1)
    expect(copyAt).toBeGreaterThan(githubAt)
    expect(githubAt).toBeGreaterThan(startAt)
    expect(hero).toContain('Paste it into your coding agent.')
  })

  it('keeps the button above the existing install snippets', () => {
    expect(page).toContain(
      'Paste it into your coding agent. It installs Lumpcode, commits the setup on a branch for you to merge, writes and tests a first lump, then starts the worker once you merge.',
    )
    expect(page).toContain('Install the CLI.')
    expect(page).toContain('installSkillLabel')
    expect(page).toContain('/lumpcode')
    const install = page.slice(page.indexOf('id="install"'))
    const copyAt = install.indexOf('<CopySetupPrompt />')
    const dividerAt = install.indexOf('Or do it yourself')
    const cliAt = install.indexOf('installCliLabel')
    expect(copyAt).toBeGreaterThan(-1)
    expect(dividerAt).toBeGreaterThan(copyAt)
    expect(cliAt).toBeGreaterThan(dividerAt)
  })

  it('does not add a docs page, sidebar entry, or nav link', () => {
    expect(readWebsite('app/utils/docsNav.ts')).not.toContain('install-prompt')
    expect(readWebsite('app/components/DocsSidebar.vue')).not.toContain('install-prompt')
    expect(readWebsite('app/components/AppHeader.vue')).not.toContain('install-prompt')
    expect(readWebsite('app/components/AppHeader.vue')).not.toContain('Copy setup prompt')
  })
})

describe('lumpcode skill', () => {
  const skill = readRepo('.agents/skills/lumpcode/SKILL.md')

  it('adds defineLump and validation proposal without dropping the authoring rules', () => {
    const section = skill.slice(skill.indexOf('## A shared defineLump for your repo'))
    expect(section).toContain('export function defineLump')
    expect(section).toContain('openPr')
    expect(section).not.toContain('openPrPostTeardown')
    expect(section).toContain('async workflow(')
    expect(section).toContain('retryUntilGreen')
    expect(section).toContain('### Propose validation')
    expect(section).toContain('requireArtifact')
    expect(section).toContain('mustSucceed')
    expect(section).toContain('push: false')
    expect(section).toContain('Do not add it silently')
    expect(section).not.toContain('requireArtifactStep')
    expect(section).not.toContain('shellCommand')
    expect(skill).toContain('Exactly **one** context source')
    expect(skill).toContain('exactly one prompt definition')
    expect(skill).toContain('lumpcode lump-plan <lumpName>')
    expect(skill).toContain('Do not run the lump unless the user asks.')
  })

  it('teaches the lean lump config: agent, contexts, fromPathTemplate (docs)', () => {
    const section = skill.slice(skill.indexOf('## A shared defineLump for your repo'))
    expect(section).toContain('agent: { ...TEMPLATE_AGENT, ...config.agent }')
    expect(skill).toContain('fromPathTemplate(')
    expect(skill).toContain('contexts:')
    for (const removed of ['postSetupWorkspace', 'contextListJson', 'getContextListFn', 'contextMatchFn']) expect(skill, removed).not.toContain(removed)
    expect(lumpBlocks(skill).join('\n')).not.toMatch(/^ {2}command:/m)
  })

  it('leads with workflows and points old lumps at the 0.12 migration', () => {
    expect(skill).toContain('### Step 5: Write the workflow')
    expect(skill).toContain('DOCS/author/workflows.md')
    expect(skill).not.toContain('DOCS/author/steps.md')
    expect(skill).toContain('DOCS/reference/migrate-0-12.md')
    expect(skill).not.toContain('DOCS/author/prompts.md')
    expect(skill).toContain('removed in 0.12')
    expect(skill).not.toContain('step-graph')
    expect(skill).toContain('branching-workflow/')
  })
})

describe('generateSeoFiles install prompt', () => {
  it('writes the markdown, the headers rule, and the llms.txt link', () => {
    generateSeoFiles({ websiteRoot })
    const asset = readWebsite('app/assets/install-prompt.md').replace(/\r\n/g, '\n')
    const expected = asset.endsWith('\n') ? asset : `${asset}\n`
    const published = readWebsite('public/install-prompt.md')
    expect(published).toBe(expected)
    expect(published.endsWith('\n')).toBe(true)

    const headers = readWebsite('public/_headers')
    expect(headers).toContain('/install-prompt.md\n  Content-Type: text/markdown; charset=utf-8\n')
    expect(headers).not.toMatch(/\/install-prompt\.md\n {2}Content-Type: text\/markdown; charset=utf-8\n {2}Link:/)

    const llms = readWebsite('public/llms.txt')
    expect(llms).toContain('https://www.lumpcode.com/install-prompt.md')
    expect(llms).toContain('## Optional')

    expect(readWebsite('public/sitemap.xml')).not.toContain('install-prompt')
    expect(readWebsite('.gitignore')).toContain('public/install-prompt.md')

    const ignored = execFileSync('git', ['check-ignore', 'packages/apps/website/public/install-prompt.md'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim()
    expect(ignored).toBe('packages/apps/website/public/install-prompt.md')
  })

  // docs (lean-api) goal 2: the website shows no removed lump field, the llms.txt facts included.
  it('shows no removed lump field in the llms.txt facts or the site examples (docs)', () => {
    generateSeoFiles({ websiteRoot })
    const llms = readWebsite('public/llms.txt')
    const facts = llms.slice(0, llms.indexOf('\n## '))
    expect(facts).toContain('`contexts`')
    expect(facts).toContain('migrate-0-12.md#the-lean-lump-config')
    const removed = /getContextListFn|contextMatchFn|contextListJson|contextOptionsFn|setupFn|teardownFn|postSetupWorkspace|skipCommitAndPush|contextRunState|codeBasePaths|branchFn|lumpVariables: \{ (model|extraArgs|agentPermissions|outputDetail)|^\s*command:/m
    for (const [name, text] of [['llms.txt facts', facts], ['app/utils/site.ts', readWebsite('app/utils/site.ts')]] as const) {
      expect(text.match(removed)?.[0], name).toBeUndefined()
    }
  })
})
