# Website copy and information architecture

Positioning, vocabulary, landing layout, and docs IA for `packages/apps/website`. Technical build, theme, dashboard sync, and SEO generation live in `code-conventions/website-and-dashboard.md`.

### Positioning & vocabulary
- **Hero & lead**: lead with the developer's situation — **Stop being the loop. Define the work once.** Kicker: `Open source. You just need git and a CLI agent.` Three concrete examples (`40 components to port. Every GitHub issue labelled agent. Every test file to strengthen.`), then lede introducing a **lump** (branches per item, diff review).
- **"Software factory"**: SEO only — `<title>`/meta (`Stop being the loop. A software factory in your repo`), `start/software-factory.md`, and one body mention (`a small software factory, as code`). Never lead with it; never say "fleet of micro software factories".
- **Landing vocabulary**:
  - Call the work unit an **item** (`context` appears once, in the `contexts` anatomy card). Never say we "write the list" (say where items come from).
  - Name the two halves **the work** (`contexts`) and **the workflow** (`workflow`), and say **a helper from lumpcode** (`openPr` in `finish`) for PR opening.
  - Avoid **git-first**, **graph**, or `origin` in landing prose (say **your git remote**; keep `git-first` in technical docs/articles).
  - Never claim Lumpcode opens PRs by default, that 1 context = 1 file or 1 PR, or that Claude Code runs shell commands by default (checks run via Lumpcode's `shell`).

### Landing sections & examples
- **Section order** (`pages/index.vue`, hero B default, `?hero=a` legacy): Hero (with inline setup prompt + popover) → `BeforeAfter.vue` ("Today" ×40 vs "With a lump" 4 steps) → `lumpcode run` / `lumpcode start` transition line → **Anatomy of a lump** (`AnatomyCarousel.vue`) → **You could script this. Or not.** → **From your laptop to a worker.** → `#worker` ocean (`Built to run without you.`) → **Lumpcode is built by its own lumps.** (12 shown omitting `presetSmoke`, stats `205 of 242`, `2 in 3`, `12 lumps`, ~$7/month agent usage note) → **What it needs, what it touches.** → Install.
- **Anatomy slides (`anatomyExamples` in `site.ts`)**: use `defineConfig` (`contexts` before `workflow`), `retryUntilGreen` (`maxAttempts: 3`), and the same `finish` calling `openPr({ provider: 'github', ... })` on every slide so diffs highlight only the domain change (no recipes in landing slides).
- **Trust & stats**: state real preset defaults accurately (including Grok Build, cursor removed), never use fake/meaningless metrics (no median time-to-merge), match lump counts to the tree shown, keep non-interactive code illustrations uncopyable (`:copyable="false"`).

### Worker positioning & docs IA
- **Laptop → worker narrative**: laptop `lumpcode run` is how you try it (current clone, no push in shared mode); worker `lumpcode start` (dedicated clone, always-on box best) is why you stay. Never contrast "CLI vs worker" (both use the CLI). Keep `shared`/`dedicated`/`global`/`tick` out of titles, nav, and hero copy.
- **CTAs & routes**: all Get started CTAs go to `/docs/start/first-pr` (single path, no mode picker, no hub page); header/footer Docs go to `/docs/start/overview`; worker path is `/docs/start/worker` (`GuidePathNav`: First PR → Worker).
- **Docs sidebar order**:
  - **Start**: Overview, First PR (splits CLI install from optional `/lumpcode` editor skill), Worker (assumes committed `.lumpcode/`, wipe warning next to `mode: dedicated`, links to groups), Watch it work, Core terms, How a run works, What is a software factory (kept last for pager flow).
  - **Examples** (`examples/`): overview, sweeps, issue-queues, backlogs, pipelines, building-blocks (anonymized real patterns).
  - **Author** / **Config**: Lump, Project, Local, Groups (0.11 `daemons` redirects here), Advanced, Types.
  - **Reference**: Commands, Packages, Troubleshooting, How Lumpcode works (sole home for internal implementation terms like `LumpExecution`, supervisor, orchestrator, executor, queues), Migrate to 0.12, Migrate to 0.11.
- Keep user-facing docs, the landing page, and the dashboard free of internal implementation names (`LumpExecution`, `supervisor`, `orchestrator`, `executor`, `due item` / `due queue`, `execution queue`) outside `reference/how-lumpcode-works.md`, and free of "no dashboard" claims. Only expose code/type names importable from `lumpcode` or real config/CLI identifiers.
