export const siteUrl = 'https://www.lumpcode.com'

export const siteTitle = 'Lumpcode — Stop being the loop. A software factory in your repo'

export const siteDescription =
  'Define a work list and its workflow in your repo. Your coding agent works through it on its own, one branch per item, with git as the only state. Open-source software factories as code.'

export const githubRepoUrl = 'https://github.com/lumpcode/lumpcode'
export const repoLumpsUrl = `${githubRepoUrl}/tree/dev/.lumpcode/lumps`
export const npmCliUrl = 'https://www.npmjs.com/package/@lumpcode/cli'

export const docs = {
  overview: '/docs/start/overview',
  getStarted: '/docs/start/first-pr',
  firstPr: '/docs/start/first-pr',
  worker: '/docs/start/worker',
  concepts: '/docs/start/run',
  commands: '/docs/reference/commands',
  lumpConfig: '/docs/config/lump',
  types: '/docs/config/types',
  localConfig: '/docs/config/local',
  groups: '/docs/config/groups',
  examples: '/docs/examples/overview',
  observe: '/docs/start/observe',
  backlog: '/docs/author/backlog',
  customAgent: '/docs/author/agents#custom-command-module',
} as const

export const skillInstall = 'npx skills add lumpcode/skills'
export const cliInstall = 'npm i -g lumpcode'

export const installCliLabel = 'The CLI. This is all you need to run a lump.'
export const installSkillLabel =
  'Optional. Helps the agent in your editor write and update lumps. Not used when a lump runs.'

export const codebaseTree = `src/components/
├── UserCard/    index.tsx  index.test.tsx
└── DataTable/   index.tsx  index.test.tsx
`

export const exampleConfig = `export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({
    COMPONENT: 'src/components/{NAME}/index.tsx',
    TEST: 'src/components/{NAME}/index.test.tsx',
  }),
  async workflow({ context, agent, shell }) {
    const { COMPONENT, TEST } = context.variables
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, check: 'npm run test',
      prompt: \`Port @\${COMPONENT} to Vue 3, update @\${TEST}.\`,
    })
  },
})
`

export const exampleBranches = [
  { name: 'lump/portToVue/UserCard', state: 'merged', label: 'merged' },
  { name: 'lump/portToVue/DataTable', state: 'open', label: 'PR open' },
] as const

export const exampleBranchesFooter = '38 components still to go.'

export const positioningLine =
  'Your coding agent already handles one task: one branch, one pull request. A software factory runs the whole list, and keeps running.'

export const sdlcLine =
  'Start small, grow big. Two commands, lumpcode setup and lumpcode run, take an existing repo to a first lump, and it stays the same tool when one lump becomes a dozen that feed each other.'

export const factoryKindsTitle = 'A fleet of micro software factories.'

export const factoryKindsLead =
  'A lump is just code, so it can be whatever factory your flow needs. Lumpcode only fixes the shape: a list of work, the prompts, the agent, one branch per item, state in git. Start with one, grow a fleet.'

export const factoryKindsLabel = 'For example'

export const factoryKinds = [
  {
    title: 'A one-time migration',
    body: 'Port every component, apply a codemod, rename an API. The list shrinks as branches merge, and the lump is done when it is empty.',
  },
  {
    title: 'Background hygiene',
    body: 'Tests where they are missing, docs that drifted, what your linter or static analysis reports. A few branches at a time, for months.',
  },
  {
    title: 'Tickets from your tracker',
    body: 'Markdown ticket folders in your repo, or a query on Jira or Azure DevOps. One branch per ticket, in the order you set.',
  },
  {
    title: 'Labelled bugs',
    body: 'GitHub issues your team labels for the agent, one fix per branch.',
  },
  {
    title: 'Factories that feed each other',
    body: 'One lump hunts bugs and files them as tickets; another fixes them once that pull request is merged.',
  },
] as const

export const factoryKindsOwn = {
  title: 'Your own flow',
  body: 'Anything your code can list becomes the work. Configs can be TypeScript, so the factory is whatever you write.',
} as const

export const fleetTitle = 'Lumpcode is built by its own lumps.'

export const fleetBody =
  'More than half of the pull requests merged into Lumpcode came from lump branches. One lump hunts bugs and another fixes them; one turns loose ideas into tickets for four backlogs (backlog, qol, docs, bugfixes), and each backlog is a few lines of config. Small ones polish, trim, and rewrite, one change per branch.'

// Measured on github.com/lumpcode/lumpcode pull requests, 2026-06-22 to 2026-11-27.
export const fleetStats = [
  { value: '205', label: 'of 242 lump pull requests merged since June' },
  { value: '2 in 3', label: 'merged pull requests in the last month came from a lump' },
  { value: '12 lumps', label: 'in this repo, from bug hunting to docs' },
] as const

export const fleetCostNote =
  'Lumpcode adds no cost of its own. On this repo, all lumps together use about $7 of agent usage a month; yours depends on your agent, your model, and how many lumps you run.'

export const setupPromptSteps = [
  'Installs the lumpcode CLI and its skill, then reads your repo: primary branch, package manager, agent CLI.',
  'Asks a few questions and commits the setup on a lumpcode/setup branch you merge as a pull request. It never pushes to your primary branch.',
  'Writes a first lump for a safe job you pick, tests it on a worker clone, and starts the worker once you merge. It stops at the first missing requirement instead of guessing.',
] as const

export const lumpsTree = `.lumpcode/lumps/
├── bugHunter/               files bugs as tickets
├── bugfixes/                fixes them, one branch each
├── autoTriage/              turns loose ideas into tickets
├── ideasToBacklog/          triages ideas with you, live
├── backlog/                 features
├── qol/                     quality of life
├── docs/                    docs and website
├── abstractionFinder/       spots duplicated code
├── abstractionImplementer/  removes it, one branch each
├── polisher/                one small polish per branch
├── trimmer/                 removes one unused piece
└── writer/                  one wording fix per branch
`

export const lumpsTreeNarrow = `.lumpcode/lumps/
├── bugHunter/
│   files bugs as tickets
├── bugfixes/
│   fixes them, one branch each
├── autoTriage/
│   turns loose ideas into tickets
├── ideasToBacklog/
│   triages ideas with you, live
├── backlog/
│   features
├── qol/
│   quality of life
├── docs/
│   docs and website
├── abstractionFinder/
│   spots duplicated code
├── abstractionImplementer/
│   removes it, one branch each
├── polisher/
│   one small polish per branch
├── trimmer/
│   removes one unused piece
└── writer/
    one wording fix per branch
`

export const needsTitle = 'What it needs, what it touches.'

export const needs = [
  {
    title: 'Your agent CLI',
    body: 'The one you already use: Claude Code, Grok Build, Codex, Copilot CLI, OpenCode, or a small module for anything else.',
  },
  {
    title: 'Your repo as context',
    body: 'The agent runs inside your repo, with your skills, AGENTS.md, docs, and conventions from the first run. Nothing to upload or index.',
  },
  {
    title: 'No account, no database',
    body: 'What is done and what remains is read from the branches on your git remote, so any clone picks up where another stopped.',
  },
] as const

export const touches = [
  'On a worker: a dedicated clone of your repo, and only its lump/… branches. On your laptop, `lumpcode run` works in your current clone and never pushes.',
  'Runs your agent CLI unattended, in the item\'s checkout, with its preset\'s defaults: Claude Code accepts edits, Codex stays in its workspace sandbox, Grok Build runs with --always-approve, Copilot and OpenCode approve theirs. Lumpcode does the commit and push.',
  'Everything is configurable: make permissions as strict as you need per lump, session, or prompt, or plug in your own agent command, sandboxed however you like. For an extra wall, give the worker its own machine, VM, or container.',
  'Never pushes to your primary branch, never merges.',
  'One item at a time per worker, by default.',
] as const

export const usageTitle = 'From your laptop to a worker.'

export const usageLead =
  '`lumpcode run` on your laptop is how you try it. A worker is how you use it.'

export const steps = [
  {
    title: 'Try it on your laptop',
    body: 'Add a folder in `.lumpcode/lumps` with a `config.ts` like the one above. `lumpcode lump-plan` lists the items without calling the agent. On your laptop, `lumpcode run` does one right in the clone you work in, on your current branch, so you see the diff in your editor. It never pushes from there.',
  },
  {
    title: 'Start a worker',
    body: 'Run `lumpcode start` in a dedicated clone: in the background, it takes the next item, pushes its branch, and moves on. You can also put several small items on one branch.',
  },
  {
    title: 'Review and merge',
    body: 'Open the pull request yourself, or let the helper open it after the push. Adjust it if needed, then merge it when it looks right. To redo an item, close the pull request and delete its branch: the worker redoes it with your latest lump.',
  },
] as const

// Visuals under the three usage steps. The terminal is an illustration, not literal CLI output.
export const stepConfigFile = 'your-repo'

export const stepConfig = `.lumpcode/
└── lumps/
    ├── strengthenTests/
    │   └── config.ts
    └── jiraTickets/
        └── config.ts
`

export const stepTerminal = [
  { tag: '$', text: 'lumpcode start', tone: 'cmd' },
  { tag: 'worker', text: 'checks for work every 5 min', tone: 'muted' },
  { tag: '$', text: 'lumpcode transcript --lumpName strengthenTests', tone: 'cmd' },
  { tag: 'live', text: 'what the agent does, as it happens', tone: 'muted' },
  { tag: 'next', text: 'formatDate', tone: 'muted' },
  { tag: 'check', text: 'npm test  ✗', tone: 'bad' },
  { tag: 'agent', text: 'fix 1/3, with the failure', tone: 'muted' },
  { tag: 'check', text: 'npm test  ✓', tone: 'good' },
  { tag: 'push', text: 'lump/strengthenTests/formatDate', tone: 'accent' },
  { tag: 'next', text: 'parseQuery', tone: 'muted' },
] as const

export const stepPullRequest = {
  title: 'Strengthen the tests for formatDate',
  branch: 'lump/strengthenTests/formatDate',
  stats: '+48 −2',
  events: [
    { kind: 'check', text: 'npm test passed on the second attempt' },
    { kind: 'open', text: 'Opened after the push by openPr' },
    { kind: 'commit', text: 'You merged it' },
  ],
  footer: 'formatDate is done; the worker moves on.',
} as const

export const objectionTitle = 'You could script this. Or not.'

export const objectionLead =
  'A for-loop over your files and a call to your agent gets you surprisingly far. Here is what you end up rebuilding.'

export const objectionCases = [
  {
    title: 'Resuming',
    body: 'A loop is easy to write. A resumable one is not. Lumpcode reads your git remote and continues where it stopped.',
  },
  {
    title: 'Blast radius',
    body: 'A bad result is one pull request you adjust or close, not a 200-file diff to untangle. If the prompt needs tweaking, the first PR shows it.',
  },
  {
    title: 'Clean workspaces',
    body: 'On a worker, each item runs in its own checkout, so a failed item never leaks into the next one, and if you turn on parallel runs, items never collide.',
  },
  {
    title: 'Nothing left running',
    body: 'Everything the agent and your checks start is stopped when they end. If a worker crashes, it restarts and cleans up what it left behind.',
  },
] as const

export const workerTitle = 'Built to run without you.'


export const workerLead =
  'Push a new lump, or a change to one, and the worker picks it up by itself: nothing to deploy, register, or restart. Several lumps share one worker.'


export const workerBranches = [
  { name: 'lump/bugfixes/missing-base-branch', state: 'open', label: 'pushed' },
  { name: 'lump/polisher/2026-11-16', state: 'open', label: 'pushed' },
  { name: 'lump/backlog/group-config-files', state: 'running', label: 'running' },
] as const

export const workerBranchesFooter = 'Overnight, from three different lumps.'

export const agents = [
  'Grok Build',
  'Copilot CLI',
  'Claude Code',
  'Codex',
  'OpenCode',
] as const

// Prototype (proto/landing-method): the method loop in the hero, then where the work comes from.
export const methodSteps = [
  {
    label: 'Define the work',
    body: 'Where the items come from, and what to do with each one: prompts, commands, checks. A folder in your repo.',
  },
  {
    label: 'Your agent works on each item',
    body: 'Inside your repo, with your skills and AGENTS.md. Retried with the failure, up to the limit you set.',
  },
  {
    label: 'One branch per item',
    body: 'Pushed to your git remote for you to review, while you do something else.',
  },
  {
    label: 'Merge, or fix the lump',
    body: 'Merge the branches that are right. When one is wrong, fix the prompt or the checks in the lump and push: the items still to come get the fix.',
  },
] as const

export const anatomyTitle = 'Anatomy of a lump.'

export const anatomyLead =
  'One TypeScript file in the lump\'s folder, in three parts: the work, what to do with each item, and what happens after the push. You commit and review it like the rest of your code: a small software factory, as code.'


export const anatomyExamples = [
  {
    id: 'base',
    label: 'Base',
    file: '.lumpcode/lumps/strengthenTests/config.ts',
    caption: ['The work: every util that has a test file, with both files.', 'The workflow: strengthen the tests; when npm test fails, the agent gets the output and tries again, up to 3 times.', 'After the push: a helper from lumpcode opens the pull request.'],
    parts: [],
    code: `import { basename } from 'node:path'
import { defineConfig, openPr, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },

  // 1. The work: the list of items
  contexts: async ({ files }) =>
    (await files())
      .filter(({ path }) => path.startsWith('src/utils/') && path.endsWith('.test.ts'))
      .map(({ path }) => ({
        name: basename(path, '.test.ts'),
        variables: { FILE: path.replace('.test.ts', '.ts'), TEST: path },
      })),

  // 2. The workflow: what happens to each item
  async workflow({ context, agent, shell }) {
    const { FILE, TEST } = context.variables
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, check: 'npm test', maxAttempts: 3,
      prompt: \`Strengthen @\${TEST}: cover the edge cases of @\${FILE}.\`,
    })
  },

  // 3. After the push: open the pull request
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch) return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
`,
  },
  {
    id: 'jira',
    label: 'Jira',
    file: '.lumpcode/lumps/jiraTickets/config.ts',
    caption: ['The work: a JQL query, so tickets your team labels become items and done ones stop coming back.', 'The workflow: the ticket summary goes into the prompt.'],
    parts: ['contexts', 'workflow'],
    code: `import { defineConfig, openPr, retryUntilGreen } from 'lumpcode'
import { jira } from '../../jira' // your Jira client

export default defineConfig({
  agent: { command: 'claude-code' },

  // 1. The work: the list of items
  async contexts() {
    const { issues } = await jira.search(
      'project = WEB AND labels = agent AND statusCategory != Done',
    )
    return issues.map((issue) => ({
      name: issue.key,
      variables: { SUMMARY: issue.fields.summary },
    }))
  },

  // 2. The workflow: what happens to each item
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, check: 'npm test', maxAttempts: 3,
      prompt: \`Implement this ticket: \${context.variables.SUMMARY}\`,
    })
  },

  // 3. After the push: open the pull request
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch) return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
`,
  },
  {
    id: 'issues',
    label: 'GitHub Issues',
    file: '.lumpcode/lumps/labelledBugs/config.ts',
    caption: ['The work: open issues with the agent label; closed ones drop out of the list.', 'The workflow: the issue text goes into the prompt, with a test for the bug.'],
    parts: ['contexts', 'workflow'],
    code: `import { execFileSync } from 'node:child_process'
import { defineConfig, openPr, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },

  // 1. The work: the list of items
  contexts() {
    const issues = JSON.parse(execFileSync('gh', [
      'issue', 'list', '--label', 'agent', '--json', 'number,body',
    ], { encoding: 'utf8' }))
    return issues.map((issue) => ({
      name: \`bug-\${issue.number}\`,
      variables: { BUG: issue.body },
    }))
  },

  // 2. The workflow: what happens to each item
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, check: 'npm test', maxAttempts: 3,
      prompt: \`Fix this bug, with a test for it:\\n\${context.variables.BUG}\`,
    })
  },

  // 3. After the push: open the pull request
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch) return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
`,
  },
  {
    id: 'generated',
    label: 'Generated',
    file: '.lumpcode/lumps/polisher/config.ts',
    caption: ['The work: no list to maintain, one item a day, named after the date.', 'The workflow: the agent follows the polisher skill, then the build and the tests must pass.'],
    parts: ['contexts', 'workflow'],
    code: `import { defineConfig, openPr, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },

  // 1. The work: the list of items
  contexts: () => [
    { name: new Date().toISOString().slice(0, 10), variables: {} },
  ],

  // 2. The workflow: what happens to each item
  async workflow({ agent, shell }) {
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, check: 'npm run build && npm test', maxAttempts: 3,
      prompt: 'Follow @.agents/skills/polisher/SKILL.md.',
    })
  },

  // 3. After the push: open the pull request
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch) return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
`,
  },
  {
    id: 'screenshots',
    label: 'Screenshots',
    file: '.lumpcode/lumps/cssToTailwind/config.ts',
    caption: ['The work: every component that still has a style block.', 'The workflow: a screenshot before the change, and the one after must match.'],
    parts: ['contexts', 'workflow'],
    code: `import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { defineConfig, openPr, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },

  // 1. The work: the list of items
  contexts: async ({ files }) =>
    (await files())
      .filter(({ path }) => path.startsWith('src/components/') && path.endsWith('.vue'))
      .filter(({ path }) => readFileSync(path, 'utf8').includes('<style'))
      .map(({ path }) => ({
        name: basename(path, '.vue'),
        variables: { FILE: path },
      })),

  // 2. The workflow: what happens to each item
  async workflow({ context, agent, shell }) {
    const { FILE } = context.variables
    await shell(\`npm run screenshot -- \${FILE}\`)
    const session = await agent.session()
    return retryUntilGreen({
      session, shell, maxAttempts: 3,
      check: \`npm run screenshot:compare -- \${FILE}\`,
      prompt: \`Replace the <style> of @\${FILE} with Tailwind.\`,
    })
  },

  // 3. After the push: open the pull request
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch) return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
`,
  },
] as const

export const anatomyParts = [
  {
    name: 'contexts',
    title: 'The work',
    body: 'Returns the list. Each item in it is a context, with its own branch. It can read anything your code can: files, tickets, an API. Git remembers which items are done.',
  },
  {
    name: 'workflow',
    title: 'What to do with each item',
    body: 'Prompts, commands, checks, retries: one async function. When it returns, Lumpcode commits and pushes the branch. If the checks stayed red, the branch is still pushed, marked as failed.',
  },
  {
    name: 'finish',
    title: 'After the push',
    body: 'Here a helper from lumpcode opens the pull request, as a draft when the checks failed. Or post to your chat, or nothing at all: Lumpcode itself stops at git\u00a0push.',
  },
] as const


export const sourcesOwn = {
  text: 'Your own source, your own checks: anything you can code.',
  link: 'See the examples →',
} as const



export const themeStorageKey = 'lumpcode-theme'

/** Address-bar color. Light is the first-visit paint; dark matches the no-JS tokens. */
export const themeColorLight = '#f3f8f8'
export const themeColorDark = '#000514'

/** Runs in <head> before paint. A stored lumpcode-theme value wins; otherwise light. Syncs theme-color. */
export const themeBootScript = `(function(){var d=document.documentElement;d.classList.add('js');var t=null;try{t=localStorage.getItem('${themeStorageKey}')}catch(e){}var v=t==='light'||t==='dark'?t:'light';d.dataset.theme=v;var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',v==='light'?'${themeColorLight}':'${themeColorDark}')})();`
