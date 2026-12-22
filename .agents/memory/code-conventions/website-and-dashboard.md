# Website and dashboard engineering

Build, theming, dashboard token sync, and SEO generation for `packages/apps/website` and `packages/apps/dashboard`.

### Build & deploy
- Nuxt 4 + Vue 3 + Vite (does not use `@lumpcode/ui`); `npm run website` serves locally; `npm run website:deploy` uploads to Cloudflare Pages (`lumpcode`). Canonical `siteUrl`: `https://www.lumpcode.com`.
- `.github/workflows/deploy-website.yml` triggers on `main` when `website/**`, `cli/DOCS/**`, `cli/package.json` (version shown in footer/sidebar via `app/utils/version.ts`), CLI/recipe schemas, or the workflow change (`fetch-depth: 0` required for git `<lastmod>`).
- `nuxt generate` copies CLI (`groupConfig`, `projectConfig`, `localConfig`) and recipes (`backlogDesc`, `featureBacklogDesc`) schemas into gitignored `public/schemas/`.

### Theme, dashboard sync & motion
- **Theme boot**: `data-theme` on `<html>` set pre-paint by `themeBootScript` (`app/utils/site.ts`; key `lumpcode-theme`, default **`light`**, no OS `matchMedia`). `:root` in `app/assets/css/main.css` is dark fallback; `ThemeToggle.vue` syncs on mount. `nuxt.config.ts` sets `meta[name="theme-color"]` (`tagPriority: 40`) ahead of `themeBootScript` (50) so dark mode can rewrite it. Never hardcode colors outside CSS tokens.
- **Dashboard sync (`packages/apps/dashboard/src/stylesAndBrand.ts`, `page.ts`)**: dark-only, flat `--bg`, read-only (no `<button>`/`<form>`). `page.unit.test.ts` enforces verbatim `:root` token match (`ROOT_CSS`) with `main.css` and all `Lumpfish.vue` SVG paths in `LUMPFISH_SHAPES` — re-sync `stylesAndBrand.ts` whenever `:root` tokens or `Lumpfish.vue` change.
- **Landing motion & visuals**: opening lumpfish school (`Aquarium.vue`, 8 teal / 2 ocean / 1 aqua / 1 deep, behind copy, `sessionStorage` `lumpcode-school-seen`, removed ~9 s after load); slow background drifters carry cargo (`FishCargo.vue`: JS/TS/diff files, 6% cake/burger/pizza) and warm colors. Respect `prefers-reduced-motion`; `[data-reveal]` hides only when `html.js` is set. No background grid; header/footer use SVG `BrandMark.vue` (not white PNG). Step visuals animate at ~170 ms/line.

### Docs rendering, redirects & SEO
- **Docs source**: `loadDocs.ts` imports `packages/apps/cli/DOCS/<section>/<page>.md` directly (no frontmatter; `# Title` + lead paragraph; GitHub-relative links rewritten by `docsHref`; avoid em dashes in headings for `slugify`).
- **Docs layout & mobile**: `docs-layout.global.ts` forces docs layout across `/docs/*` (`/docs/start/first-pr`, `/docs/start/worker`, etc.). Mobile uses sticky navbar burger + drawer search (no Ctrl/Cmd+K).
- **Redirects**: `public/_redirects` emits Cloudflare `301` rules (with trailing-slash twins) for `/docs`, `/docs/start`, `/docs/get-started*`, old flat `/docs/<page>`, and `/docs/config/daemons`; `pages/docs/[[...slug]].vue` honors `docsRedirects`.
- **Search & agents (`seo/generateSeoFiles.ts`)**: indexes h2/h3 sections (`docsSearch.ts`) keeping backtick/fenced identifiers; generates `public/sitemap.xml`, `llms.txt`, `llms-full.txt`, raw `.md` doc copies (with `Content-Type: text/markdown` + canonical `Link` in `_headers`), and `public/install-prompt.md` (single source `app/assets/install-prompt.md`, no canonical `Link`, excluded from sitemap). JSON-LD in `app/utils/structuredData.ts`.
- **Tests (`npm run test -w=@lumpcode/website`)**: `themeBoot.unit.test.ts`, `docsLinks.unit.test.ts` (links, anchors, `lumpcode.com/docs/` URLs in `cli`/`core`/`recipes`), `installPrompt.unit.test.ts` (no 0.12 removed fields in `site.ts`, `install-prompt.md`, `llms.txt`, `lumpcode/SKILL.md`), `installPromptDryRun.unit.test.ts`.
