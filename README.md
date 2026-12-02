# S.T.A.R.K.

**Suite of Tools for Analysis, Repositories & Knowledge** — a web-based suite of Marvel-named modules:

- **J.A.R.V.I.S.** — _Just A Relational Visualization & Interactive SQL_: explore and manage MySQL databases without writing SQL by hand.
- **E.D.I.T.H.** — _Every Diff, Index, Tree & History_: a visual Git playground. A live status board (working directory → staging area → repository) where files move with a click; line- and hunk-level staging; commit (amend, sign-off); branches, tags, merge; fetch / pull / push with live progress; worktrees; stash; a history graph with cherry-pick, revert, reset; rebase the current branch onto another (`git rebase <branch>`: **Rebase onto…** in Branches, the branch menu or the palette); a drag-and-drop interactive rebase (pick, reword, edit, squash, fixup, drop); and a Conflicts view (Alt+2) that lists every conflicted file, opens each in an editor with Accept current / incoming / both / base, F7 / Shift+F7 between conflicts and Mark resolved — plus keep-ours / take-theirs / delete for files git cannot merge as text — with continue / skip / abort. Repositories are folders on the machine running the server, added by path or cloned from a URL.
- **F.R.I.D.A.Y.** — _Find, Read, Inspect, Develop — All Yours_: an IDE for the repositories EDITH knows. A file explorer (create, rename, delete), tabs and a syntax-highlighting editor (CodeMirror 6) that keeps line endings, encoding and undo history per file; open any file by name (⌘⇧R / Ctrl+Shift+R, or ⌘P / Ctrl+P); with a preview of each file as you move through the results; search inside every file (Ctrl+H, with case, whole-word, regex and file filters, the lines around each match, and ↑/↓ previewing each result in an italic preview tab); find and replace in a file (⌘F / Ctrl+F); go to a method, class or field in the file (⌘O / Ctrl+O, previewing as you move; Ctrl+Shift+↓/↑ for the next / previous one); and built-in extensions, all off until you enable them in the Extensions view: Java, JSP, Prettier, XML and SQL formatters (Shift+Alt+F, or on save), JSP language support, bracket colours, indent guides, minimap, word wrap, TODO highlight, colour preview, whitespace and Vim. Extension choices are kept per browser. Merge conflicts are resolved in E.D.I.T.H.'s Conflicts view, which uses this editor. Saving refuses to overwrite a file changed on disk since it was opened. All shortcuts are listed in Settings.
  - **Terminal** (the **Terminal** button at the right of FRIDAY's view tabs, or Ctrl+` to show/hide, Ctrl+Shift+` for a new shell): real shells in the repository's folder that survive reloads and module switches; clickable `file:line` links (stack traces, compiler errors) that open in the editor; an arc-reactor tab indicator while a command runs and a toast when a long one finishes out of view; **Protocols** — one-click commands suggested from npm / Maven / Gradle / Make files plus your own; run the editor selection (⌘⇧Enter / Ctrl+Shift+Enter); drag a file from the explorer to type its path; find in output, text size, multi-line paste confirmation; macOS line editing (Option+⌫ deletes a word, Option+←/→ moves by word, ⌘←/→ jumps to line start/end, ⌘⌫ clears the line). On by default only when JARVIS is local (see `JARVIS_TERMINAL` in DEPLOYMENT.md).
  - **Claude Code:** the **Claude** button in the terminal starts Claude Code, which connects to FRIDAY the way it does to VS Code: it sees the open file and selection, opens files at a line, and proposes edits as a diff you **Accept** or **Reject**. ⌘⌥K / Ctrl+Alt+K sends the selection to Claude as an @-mention.
  - **Claude chat:** the **Chat** button at the right of FRIDAY's view tabs (Ctrl+Alt+I) opens the Claude chat panel, docked on the right by default and movable like the others. Ask about the repository or have Claude change it: it reads files on its own, and asks before it edits a file (showing the diff) or runs a command (**Allow**, **Allow for this chat**, **Deny**). Replies stream in; conversations are kept per repository while the server runs; pick Opus, Sonnet or Haiku in the header. First use: **Download the Claude agent** (Anthropic's Claude Agent SDK, ≈360 MB, into the data folder), then connect _your own_ Anthropic account with an API key from the Claude Console. The key is checked with Anthropic, stored encrypted and never sent back to the browser; usage is billed to that account. (Anthropic does not allow third-party apps to offer claude.ai Pro/Max sign-in. People with a Claude subscription can use **Start Claude Code** in the terminal instead, where the terminal is available: Claude Code signs in with their own account and links to the editor. The portable zip has no terminal.)
  - **GitHub Copilot:** grey-text suggestions as you type (Tab accepts, Esc dismisses, Alt+\\ asks for one). Enable it under Extensions → AI: it installs GitHub's Copilot language server on first use and signs in with a GitHub device code, as VS Code does (a Copilot plan is needed; Free works).
  - **Accounts** (the person icon at the right of FRIDAY's view tabs): connect or disconnect Claude and sign in to or out of GitHub Copilot in one place; a dot shows when one is not connected yet.
  - **Movable panels:** drag a panel's header (or use its Move menu) to dock the side panel and the terminal on the left, right or bottom; two panels in one place split with a draggable divider. Layout is remembered; reset it from the command palette.

Switch modules from the sidebar. JARVIS keeps its URLs (`/overview`, …); EDITH lives under `/edith/<view>` and FRIDAY under `/friday/<view>`.

## J.A.R.V.I.S.

> **Status: Phases 1–9 complete; Phase 10 (quality and release) in progress.** Connect to MySQL; browse a database in a searchable explorer tree and as an interactive relationship diagram; browse, filter, export **and edit** table data (forms, inline cells, bulk changes — previewed with affected-row counts and applied in one transaction); build queries visually, including computed columns, CASE, subqueries, UNION, window functions, CTEs and JSON paths, or type SQL; keep a query history and saved queries in folders; inspect and change table structure (columns, keys, indexes, foreign keys) and manage databases, views, routines and triggers — every structural change shows the generated SQL, explains destructive effects and needs explicit confirmation. Read-only connections refuse every write. Interface scale 50–150%, standard and Marvel-AI themes. See [TASKS.md](./TASKS.md).

The product specification lives in [`PROMPT.md`](./PROMPT.md) and is the source of truth.

## Requirements

- Node.js ≥ 22.12 (developed on 24 LTS; see `.nvmrc`)
- npm ≥ 10
- A MySQL 8.0+ server to connect to (MySQL-compatible servers should work but are untested)
- For E.D.I.T.H. and F.R.I.D.A.Y.: `git` 2.30+ on the server's `PATH` (the Docker image includes it; the portable zip does not — EDITH says so when git is missing)

## Quick start

```bash
npm install
npm run dev
```

- Web app: <http://localhost:5173>
- API: <http://127.0.0.1:4310/api/health>

To try it against a ready-made demo schema, run `npm run db:init` and use the credentials it writes to `.env.test` (see [DEVELOPMENT.md](./DEVELOPMENT.md#development-database)).

Configuration is optional; copy `.env.example` to `.env` to change ports or the data directory.

## Scripts

| Command                                    | What it does                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`                              | Starts the API (tsx watch) and web app (Vite) together                                                                   |
| `npm run build`                            | Builds shared → server → web for production                                                                              |
| `npm start`                                | Runs the built server; with `NODE_ENV=production` it also serves the built web app                                       |
| `npm run package:portable`                 | Builds `dist-portable/JARVIS-<version>-portable.zip`: runs on macOS (Apple Silicon) and Linux x64 with nothing installed |
| `npm run verify`                           | Typecheck + lint + format check + unit/integration tests                                                                 |
| `npm test`                                 | Vitest across all workspaces                                                                                             |
| `npm run test:e2e`                         | Playwright end-to-end tests (first run: `npx playwright install chromium`)                                               |
| `npm run db:init` / `db:start` / `db:stop` | Project-local MySQL dev instance on port 3307                                                                            |
| `npm run lint` / `npm run format`          | ESLint / Prettier                                                                                                        |

## Repository layout

```
apps/web         React + Vite + Tailwind frontend
apps/server      Express API (the only process that talks to MySQL or runs git)
packages/shared  Zod schemas, types and constants shared by both
e2e              Playwright tests
docs             API reference and progress log
```

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — system design, security model, design system
- [DEVELOPMENT.md](./DEVELOPMENT.md) — workflow, conventions, testing
- [DEPLOYMENT.md](./DEPLOYMENT.md) — hosting JARVIS for access from other machines
- [docs/API.md](./docs/API.md) — HTTP API reference
- [docs/PROGRESS.md](./docs/PROGRESS.md) — development log
- [TASKS.md](./TASKS.md) — checklist, known issues, technical decisions

## Security notice

By default JARVIS runs on your own machine, bound to `127.0.0.1`, with no login. To open it from other machines, set `JARVIS_AUTH_PASSWORD`: this turns on a sign-in screen, and JARVIS refuses to listen on a network interface without it. It is a single shared account, not multi-user access control. See [DEPLOYMENT.md](./DEPLOYMENT.md). Connection passwords are encrypted at rest in `~/.jarvis`, with the limitations described in the architecture document. **E.D.I.T.H. and F.R.I.D.A.Y. run git and edit files on the server machine:** anyone who can sign in can open, read and write any folder the server account can read, and repository hooks run as that account — only open repositories you trust. See the security section of [ARCHITECTURE.md](./ARCHITECTURE.md) for what is required before multi-user or internet deployment.
