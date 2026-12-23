import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { slugify } from './renderMarkdown'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')
const docsRoot = join(repoRoot, 'packages/apps/cli/DOCS')

function withoutFences(markdown: string): string {
  return markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
}

/** Heading ids as `renderMarkdown` builds them: slugify of the text, `-2`, `-3`… on repeats. */
function headingIds(markdown: string): Set<string> {
  const seen = new Map<string, number>()
  const ids = new Set<string>()
  for (const [, raw] of withoutFences(markdown).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const text = (raw ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '')
    const base = slugify(text) || 'section'
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    ids.add(n === 0 ? base : `${base}-${n + 1}`)
  }
  return ids
}

/** `section/page.md` → heading ids, for every page of `DOCS/<section>/`. */
const pages = new Map<string, Set<string>>()
for (const section of readdirSync(docsRoot)) {
  if (!statSync(join(docsRoot, section)).isDirectory()) continue
  for (const file of readdirSync(join(docsRoot, section)).filter((name) => name.endsWith('.md'))) {
    pages.set(`${section}/${file}`, headingIds(readFileSync(join(docsRoot, section, file), 'utf8')))
  }
}

/** Undefined when `page#anchor` resolves, else why not. */
function brokenReason(page: string, anchor: string | undefined): string | undefined {
  const ids = pages.get(page)
  if (ids === undefined) return `no page ${page}`
  if (anchor !== undefined && anchor !== '' && !ids.has(anchor)) return `no heading #${anchor} in ${page}`
  return undefined
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path)
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : []
  })
}

describe('docs links (docs)', () => {
  it('resolves every relative link between DOCS pages to a file and a heading', () => {
    const broken: string[] = []
    for (const page of pages.keys()) {
      const markdown = withoutFences(readFileSync(join(docsRoot, page), 'utf8'))
      for (const [, target] of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (target === undefined || /^[a-z]+:/i.test(target)) continue
        const [path = '', anchor] = target.split('#')
        if (path !== '' && !path.endsWith('.md')) continue
        const resolved = path === '' ? page : relative(docsRoot, resolve(docsRoot, dirname(page), path))
        const reason = brokenReason(resolved.split('\\').join('/'), anchor)
        if (reason !== undefined) broken.push(`${page}: ${target} (${reason})`)
      }
    }
    expect(broken).toEqual([])
  })

  it('resolves every lumpcode.com/docs URL the CLI, core and recipes print', () => {
    const broken: string[] = []
    const roots = ['packages/apps/cli/src', 'packages/core/src', 'packages/recipes/src']
    for (const file of roots.flatMap((root) => sourceFiles(join(repoRoot, root)))) {
      const source = readFileSync(file, 'utf8')
      for (const [url, section, page, anchor] of source.matchAll(
        /lumpcode\.com\/docs\/([a-z0-9-]+)\/([a-z0-9-]+)(?:#([a-z0-9_-]+))?/g,
      )) {
        const reason = brokenReason(`${section}/${page}.md`, anchor)
        if (reason !== undefined) broken.push(`${relative(repoRoot, file)}: ${url} (${reason})`)
      }
    }
    expect(broken).toEqual([])
  })

  it('has one canonical section per lean-api topic', () => {
    const canonical = [
      'author/contexts.md',
      'author/agents.md',
      'config/project.md#prepare-every-worktree',
      'author/workflows.md#prepare-and-finish-a-branch',
      'start/run.md#when-a-context-is-not-pushed',
      'author/recipes.md#open-a-pull-request-after-push',
      'reference/commands.md#lumpcode-reset-presets',
      'reference/migrate-0-12.md#the-lean-lump-config',
    ]
    const broken = canonical.flatMap((target) => {
      const [page = '', anchor] = target.split('#')
      const reason = brokenReason(page, anchor)
      return reason === undefined ? [] : [`${target} (${reason})`]
    })
    expect(broken).toEqual([])
  })

  it('has one canonical section per followup topic, linked from the workflow guide, the config reference and the commands', () => {
    const canonical = [
      'author/followups.md#when-a-followup-starts',
      'author/followups.md#register-listeners-then-return',
      'author/followups.md#files-and-paths',
      'author/followups.md#sessions',
      'author/followups.md#lock',
      'author/followups.md#git',
      'author/followups.md#once-and-state',
      'author/followups.md#close-a-followup',
      'author/followups.md#open-a-pr-and-answer-review-comments',
      'author/followups.md#lumps-that-push-nothing',
      'author/followups.md#example-a-coordinator-per-feature-branch',
      'author/followups.md#the-host',
      'author/followups.md#crashes-and-restarts',
      'author/followups.md#logs',
      'reference/commands.md#followups',
    ]
    const broken = canonical.flatMap((target) => {
      const [page = '', anchor] = target.split('#')
      const reason = brokenReason(page, anchor)
      return reason === undefined ? [] : [`${target} (${reason})`]
    })
    expect(broken).toEqual([])
    const linkers = ['author/workflows.md', 'config/lump.md', 'reference/commands.md', 'start/worker.md']
    const unlinked = linkers.filter((page) => !/\]\((?:\.\.\/author\/)?followups\.md[#)]/.test(readFileSync(join(docsRoot, page), 'utf8')))
    expect(unlinked).toEqual([])
  })
})
