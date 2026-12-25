# Fix what a tool reports

Lumps whose work list comes from outside the repo: a code-quality server, an issue tracker, a monitoring tool. A `contexts` function queries it on every pass, so new issues show up and fixed ones stop coming back.

## Static-analysis issues, grouped per file

Pull open issues from a code-quality server (SonarQube here), group them by file, and fix one file per context. Source files go before test files. Each fix must pass lint and typecheck before it is committed.

```ts .lumpcode/lumps/fixStaticAnalysis/config.ts
import { defineConfig, retryUntilGreen } from 'lumpcode'

type SonarIssue = { component: string; line?: number; rule: string; message: string }

const isTest = (file: string) => /\.(test|spec)\.[jt]sx?$/.test(file)

export default defineConfig({
  agent: { command: 'copilot' },
  async contexts() {
    const url = `${process.env.SONAR_URL}/api/issues/search?componentKeys=${process.env.SONAR_PROJECT}&resolved=false&ps=500`
    const auth = Buffer.from(`${process.env.SONAR_TOKEN}:`).toString('base64')
    const response = await fetch(url, { headers: { Authorization: `Basic ${auth}` } })
    const { issues } = (await response.json()) as { issues: SonarIssue[] }

    const byFile = new Map<string, string[]>()
    for (const issue of issues) {
      const file = issue.component.slice(issue.component.indexOf(':') + 1) // drop the project key
      byFile.set(file, [...(byFile.get(file) ?? []), `- line ${issue.line ?? '?'} (${issue.rule}): ${issue.message}`])
    }
    return [...byFile].map(([file, lines]) => ({
      name: file.replaceAll('/', '__').replaceAll('.', '_'),
      variables: { FILE: file, ISSUES: lines.join('\n') },
      options: { priority: isTest(file) ? 2 : 1 },
    }))
  },
  async workflow({ context, agent, shell }) {
    const { FILE, ISSUES } = context.variables
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt:
        `Fix these static-analysis issues in @${FILE}:\n\n${ISSUES}\n\n` +
        'Keep behavior identical and limit the change to each root cause.',
      check: 'npm run lint && npm run typecheck',
      maxAttempts: 4,
    })
    if (!green.succeeded) return { push: false, message: `Lint or typecheck still red on ${FILE}.` }
    return { message: `Fixed the reported issues in ${FILE}.` }
  },
  numberOfContextsPerBranch: 5,
  maximumNumberOfConcurrentBranches: 2,
})
```

- Secrets come from the worker's environment. Keep them out of the repo; a gitignored `.env` that the config loads is fine.
- Five files per branch, two branches open at most: the worker produces about ten fixed files per review round, then waits for you.
- The issue text goes straight into the prompt from a context variable, so the agent knows exactly what to fix and you can see it in `lump-plan --contexts --json`.
- A file that stays red is held back with `push: false`. The other files of its branch are still pushed: see [How a run works](../start/run.md#when-a-context-is-not-pushed).

## Labelled bugs, verified in a browser

Your team adds an `agent` label to a bug; the next pass picks it up. The agent gets the bug text and its screenshots, a running copy of the app, and must leave a short report with proof before the branch is pushed.

```ts .lumpcode/lumps/fixLabelledBugs/config.ts
import { execFileSync } from 'node:child_process'
import { defineConfig, openPr, requireArtifact, retryUntilGreen } from 'lumpcode'
import { startDevServer, stopDevServer } from '../../helpers/devServer'

export default defineConfig({
  agent: { command: 'copilot' },
  contexts() {
    const issues: { number: number; title: string; body: string }[] = JSON.parse(execFileSync('gh', [
      'issue', 'list', '--label', 'agent', '--state', 'open', '--json', 'number,title,body',
    ], { encoding: 'utf8' }))
    return issues.map((issue) => ({
      name: `bug-${issue.number}`,
      variables: {
        TITLE: issue.title,
        BODY: issue.body,
        REPORT: `.lumpcode/lumps/fixLabelledBugs/reports/bug-${issue.number}.md`,
      },
    }))
  },
  async workflow({ context, agent, shell, workspacePath }) {
    const { TITLE, BODY, REPORT } = context.variables
    const appUrl = await startDevServer(workspacePath)
    try {
      const session = await agent.session()
      const fix = await retryUntilGreen({
        session,
        shell,
        prompt: `Fix this bug: ${TITLE}

${BODY}

The app is running at ${appUrl}. Reproduce the bug in the browser before
changing code, make the smallest fix, then reload and verify. Do not commit.`,
        check: 'npm run lint && npm run typecheck',
      })
      const report = await requireArtifact({
        session,
        workspacePath,
        path: String(REPORT),
        prompt: `Write @${REPORT}: root cause, the fix, and how you verified it in the browser, with screenshots.`,
        maxAttempts: 3,
      })
      if (!report.succeeded) return { push: false, message: `No report at ${REPORT}.` }
      return { succeeded: fix.succeeded, message: fix.succeeded ? `Fixed: ${TITLE}` : 'Lint or typecheck still red.' }
    } finally {
      stopDevServer(workspacePath)
    }
  },
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch === undefined) return
    return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
  keepHistory: true,
  maximumNumberOfConcurrentBranches: 3,
})
```

- **The label is the opt-in.** Humans decide which bugs the agent gets. Swap `gh issue list` for `az boards query --wiql …` (Azure DevOps) or your tracker's API; the shape is the same.
- **A running app.** The workflow starts the dev server before the first prompt and stops it in `finally`, even when a call fails. Shared helpers live in `.lumpcode/helpers/`, outside `lumps/`. A sketch is in [Building blocks](building-blocks.md#start-a-dev-server-for-the-agent).
- **Proof, not promises.** `requireArtifact` prompts until the report file exists. Without it, the workflow returns `push: false`, so the branch stays unpublished and the bug is tried again on the next pass. A fix that is still red on lint is pushed as failing, and `openPr` opens its PR as a draft.
- Give the agent a browser tool (for example a Playwright MCP server in its own config). Lumpcode only runs the agent; the tools are the agent's.
