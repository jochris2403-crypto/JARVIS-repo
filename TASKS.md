# S.T.A.R.K. — Development Checklist

S.T.A.R.K. (Suite of Tools for Analysis, Repositories & Knowledge) hosts modules: **V.E.R.O.N.I.C.A.** (databases — MySQL, PostgreSQL, Cassandra; formerly J.A.R.V.I.S., Phases 1–10), **E.D.I.T.H.** (Git playground, Phases E1–E9), **F.R.I.D.A.Y.** (IDE), **H.O.M.E.R.** (Redis) and **K.A.R.E.N.** (API playground).

Source of truth for requirements: [`PROMPT.md`](./PROMPT.md). Legend: `[x]` done and verified · `[~]` in progress · `[ ]` pending.

## Phase 1 — Foundation ✅

- [x] Monorepo (npm workspaces), TypeScript strict, ESLint, Prettier
- [x] Shared contract package (Zod schemas, workspace definitions, error codes)
- [x] API server: config validation, logger with redaction, error handling, security guard, `/api/health`
- [x] Design system: tokens (dark + light), typography, UI primitives
- [x] Application shell: sidebar, top bar, workspace tabs, status bar
- [x] Navigation: routes for 7 workspaces + settings, command palette, keyboard shortcuts
- [x] Notifications: toasts + notification centre
- [x] Settings page (theme, reduced motion, server status, shortcut reference)
- [x] Dev scripts (`dev`, `build`, `start`, `verify`)
- [x] Test infrastructure: Vitest, React Testing Library, Supertest, Playwright
- [x] Documentation: README, ARCHITECTURE, DEVELOPMENT, API, PROGRESS

## Phase 2 — Database Connectivity ✅

- [x] Encrypted local store for connection profiles (AES-256-GCM, key file or `JARVIS_SECRET_KEY`)
- [x] Connection manager: mysql2 pools, connect timeout, SSL options, lifecycle, graceful shutdown
- [x] Endpoints: list, create, update, delete, test, connect, disconnect, databases, schema
- [x] Connection dialog: name, host, port, user, password, default database, SSL (verify + CA), timeout, read-only
- [x] Test connection (unsaved settings, or saved connection with its stored password)
- [x] Sidebar connection list (most recent first) with connect / disconnect / edit / delete
- [x] Delete requires explicit confirmation
- [x] Top bar: active connection switcher, database selector, schema refresh
- [x] Schema introspection: tables, views, columns, primary keys, indexes, foreign keys, routines, triggers
- [x] Relationships derived from foreign keys with one-to-one / many-to-one cardinality
- [x] Overview shows real schema totals and a table list; sidebar Explorer lists tables and views
- [x] Session restore after reload; recovery when the server restarts or a session is lost
- [x] Passwords never returned to or stored in the browser (asserted in tests)
- [x] Project-local MySQL dev instance + demo schema (`npm run db:init`)
- [x] Tests: 55 server (incl. live MySQL), 33 web, 8 end-to-end

## Phase 3 — Schema Explorer ✅

- [x] Hierarchical tree (PROMPT.md §6): database → tables (columns, indexes, constraints, relationships, triggers), views (columns), stored procedures and functions (parameters), triggers
- [x] Expand/collapse; WAI-ARIA tree keyboard pattern (one tab stop, arrows, Home/End, Enter, Shift+F10 / Menu key for actions)
- [x] Search table and column names (matching columns revealed under their table), filter by object type; sidebar and workspace trees keep separate search and expansion
- [x] Right-click menu and a "⋯" button per object with the same actions: open, show definition, show in Relationship Designer, add to query, count rows exactly, copy name, copy SELECT, refresh
- [x] Schema Explorer workspace: tree + details, object and tab in the URL (deep links, reload-safe); database overview with sortable object table and totals
- [x] Table details: rows (estimate, or exact on request), size, engine, collation, auto-increment, dates; tabs for columns (PK/FK/UQ/IDX markers), indexes, constraints (PK, unique, FK, CHECK), relationships (both directions, navigable), triggers, definition (`SHOW CREATE`)
- [x] Routines: signature, parameters with modes, return type, deterministic, data access, security, definer; triggers: table, timing, event, order; all with definitions
- [x] Introspection extended: CHECK constraints (tolerant of servers without them), routine parameters and characteristics, trigger order/definer, auto-increment and update time
- [x] New endpoints: object definition (privilege-aware) and exact row count (time-limited, cancellable)
- [x] Tests: server 119 (incl. live MySQL, awkward identifiers), web 105, end-to-end 27

## Phase 4 — Relationship Visualization ✅

- [x] Interactive ERD (React Flow) built from declared foreign keys; parents left, children right
- [x] Table nodes: name, primary key, foreign-key markers, columns, data types, view / junction badges
- [x] Lines show cardinality (1 → N, 1 → 1, N ↔ N) and are solid for real constraints
- [x] Many-to-many: junction tables detected; optional "Merge junctions" draws one N:N link
- [x] Inferred relationships: opt-in, dashed, labelled "inferred", explained as not enforced; never used for joins
- [x] Zoom, pan, drag, fit, auto layout, full screen (Esc to exit); hand-arranged positions saved per database
- [x] Changing an option (merge junctions, inferred, hide unrelated, highlight, detail) never moves tables or the viewport; only a new database or Auto layout re-arranges
- [x] Minimap removed at the owner's request
- [x] Expand/collapse per table; global detail level (All / Keys / Names), compact by default for large schemas
- [x] Select one or many (click, ⌘/Ctrl/Shift-click); moving a table never changes the selection; clicking empty canvas clears it
- [x] Toolbar in two fixed rows (actions, view options) with no sideways scrolling
- [x] Highlight direct parents and children, all ancestors, all descendants, or everything connected
- [x] Hide unrelated (focus on a selection); search for a table and jump to it
- [x] Details panel: parents, children, columns involved, constraint names, delete rules; click to navigate
- [x] Send selected tables to the Query Builder, ordered so foreign-key joins apply
- [x] One table at a time (the default view): a searchable table list with parent/child counts; the chosen table with only its related tables, by Direct / All parents / All children / Everything connected; walk to a parent or child from the diagram or the panel (the option is kept), with Back and a breadcrumb trail; links from the Schema Explorer open the table here; "Whole database" for the full diagram
- [x] Verified on a 300-table / 303-relationship schema: ~0.3 s first paint, 60 fps
- [ ] Self-referencing foreign keys draw as a simple loop (works, not pretty)
- [ ] Foreign keys into another database are listed in the details panel, not drawn

## Phase 5 — Visual Query Builder ✅ (built ahead of Phases 3–4 at the owner's request)

- [x] QuerySpec contract in `packages/shared`; server-side compiler → `{ sql, params, displaySql }`
- [x] Select tables from the sidebar explorer and inside the builder; related tables offered one click away
- [x] Columns: individual, all/none per table, output names (aliases), reorder, DISTINCT
- [x] Joins: INNER / LEFT / RIGHT / CROSS, self joins, multiple and composite conditions, custom operators
- [x] Joins suggested from foreign keys (either direction), editable; join overview strip
- [x] Conditions: all 15 operators, AND/OR, nested groups, value or column comparison, IN lists, BETWEEN
- [x] Aggregates (13 functions, DISTINCT, GROUP_CONCAT separator), GROUP BY, HAVING, aliases
- [x] ORDER BY (columns and aggregates, multiple keys), LIMIT, OFFSET
- [x] Live SQL preview from the server (readable and as-sent views, bound values, copy)
- [x] Run, cancel (`KILL QUERY`), time limit, duration, row count, MySQL error details, result grid, paging
- [x] Tests: compiler (incl. injection attempts), executor timeout/cancel on live MySQL, UI, end-to-end
- [x] Select tables from the relationship diagram (details panel → Add to query)
- [ ] Step 7 advanced operations: subqueries, EXISTS, UNION, CASE, scalar/date/string/math functions, window functions, CTEs, JSON functions — none implemented; the UI says so

## Query Builder — typed SQL ✅

- [x] Visual | SQL switch in the Query Builder; SQL mode runs any single statement typed by hand (SELECT, SHOW, EXPLAIN, INSERT, UPDATE, DELETE, DDL…); "Run selection" runs only the selected text; ⌘/Ctrl+Enter; text kept across reloads; "Edit as SQL" opens the builder's generated SQL in the editor
- [x] Writes are confirmed first (statement shown, warnings for UPDATE/DELETE without WHERE, DROP, TRUNCATE) and report affected / changed rows, the new AUTO_INCREMENT id and MySQL's info line; the schema reloads after DDL
- [x] Server: deny-by-default read/write classifier (shared with the client), `confirmWrite` required, one statement per request, transaction control and session settings refused, fresh session per statement, time limit, cancel, 1,000-row cap
- [x] **Read-only connections enforced** for typed SQL: writes refused, and statements run in a READ ONLY session as a backstop
- [x] Tests: classifier (52 cases), live-MySQL route tests (reads, writes with confirmation, read-only refusal and backstop, row cap, cancel, no session leakage), component tests

## Query Builder — Live mode ✅

- [x] "Live" switch on the results: re-runs the last query every 1, 2, 5, 10 or 30 s and highlights changed cells and new rows (rows matched by primary key when possible), with removed-row count and "updated … ago"
- [x] One poll at a time, paused while the tab is hidden or the Query Builder is not on screen; aborted by a manual run; stops itself (and says why) on an error; warns when the draft differs from the query being polled
- [x] Tests: diff unit tests, component tests (changes highlighted, error stops Live, leaving stops polling), end-to-end against MySQL (a row changed by another client appears and is highlighted)

## Phase 6 — Data Explorer ✅

- [x] Table picker; header facts: rows (estimate, exact on request, or matching count), columns, key, foreign keys, indexes; link to structure
- [x] Server-side pagination (50–1000 rows), multi-column sorting with a primary-key tie-break, global search, per-column header filters with a small syntax, filter builder with AND/OR and type-aware operators
- [x] Literal text matching (`contains`, `starts with`, `ends with`, `does not contain`) added to QuerySpec and the Query Builder: `%` and `_` are never wildcards, in any SQL mode
- [x] Column visibility, resizing (drag, double-click to reset), reordering (drag or menu); remembered per table
- [x] Row selection (Shift for ranges, page select-all), cell-range selection (click, Shift-click, drag, arrows, ⌘/Ctrl+A) and copying as TSV
- [x] Record view: every column read by primary key; previous/next; copy as JSON; links to the parent row of each foreign key and to child rows referencing this one (URL-based, back/forward work)
- [x] Export CSV or JSON of all matching rows, the page, or the selected rows — streamed by the server to a one-time download link
- [x] Virtualised rows and columns; measured on 60 columns × 20,000 rows (development build): 1,000-row page ≈ 95 ms, scrolling 60 fps (17 ms median frame), search ≈ 0.43 s including the 300 ms debounce
- [x] Tests: server 131 (export streaming, quoting, abort, literal matching), web 131, end-to-end 31

## Phase 7 — Data Management ✅

- [x] Metadata-driven insert/edit forms (input per column type, NULL/DEFAULT toggles, auto-increment and generated columns left to MySQL); inline cell editing with a pending-changes bar; delete; bulk delete and bulk "set column"
- [x] Transactions (all pending changes in one, rolled back on any error or stale count); preview of the exact statements with affected-row counts, cascade warnings and explicit confirmation

## Phase 8 — Schema Management ✅

- [x] Table Structure workspace: create/rename/drop table; add/modify/rename/drop column
- [x] Primary key (add/replace/drop), foreign keys, unique constraints, indexes (normal/unique/full-text, prefix lengths); CHECK constraints shown and droppable; SHOW CREATE TABLE
- [x] Server-generated SQL preview, risk level and destructive-change explanation, explicit confirmation (typed name for drops), stale-preview detection
- [x] Database Management workspace: create/drop databases; views (create/rename/drop), procedures and functions (create/drop), triggers (create/drop); truncate and copy table structure; definitions for every object

## Phase 9 — Advanced Features ✅

- [x] Query history (every builder run, visual and SQL, stored server-side); saved queries with folders; reopen visually
- [x] Database overview dashboard (real metadata only; sections the account cannot read are listed as unavailable)
- [x] Advanced SQL in the query builder: computed columns with whitelisted functions, CASE, IN/EXISTS subqueries (optionally correlated), UNION/UNION ALL, window functions, non-recursive CTEs, JSON paths — all compiled server-side from a structured spec
- [x] Performance: route-based code splitting (initial load 1,165 kB → 781 kB); large-schema handling partly (see known issues)

## Phase 10 — Quality and Release (in progress)

- [x] Repo-wide typecheck, lint, format; 532 unit/route tests and 38 end-to-end tests passing against the dev MySQL
- [x] Error boundary for workspaces (a chunk that fails to download offers a reload)
- [ ] Coverage review; security review of the new write paths; performance pass on very large schemas

## E.D.I.T.H. — Git playground (Every Diff, Index, Tree & History)

Decisions (2026-12-02): suite renamed S.T.A.R.K. (visible name only — `@jarvis/*` packages and `JARVIS_*` env vars stay); repos are local paths on the server machine or cloned from a URL; push/pull use the machine's own git credentials (non-interactive).

- [x] E1 Shell: `MODULES` in shared, module switcher, per-module sidebar/top bar/tabs/palette; JARVIS URLs unchanged, EDITH under `/edith/<view>`; visible rename to S.T.A.R.K.
- [x] E2 Repo registry (`repos.json`), add by path, clone; git runner (no shell, `-z` formats, per-repo mutex); Status view with click-to-stage, stage/unstage all
- [x] E3 Diff viewer, hunk staging, discard
- [x] E4 Commit (amend, identity check)
- [x] E5 Branches: create, switch, rename, delete, merge
- [x] E6 Fetch, pull (ff-only / merge / rebase), push (upstream, force-with-lease); long-running jobs with progress and cancel
- [x] E7 History graph (lanes from parents), commit details
- [x] E8 Worktrees, stash, tags
- [x] E9 Cherry-pick, interactive rebase, conflict resolution (continue / skip / abort)
- [x] E10 Reset tab (soft / mixed / hard) with impact preview, backup branch and typed consent for hard; vertical / horizontal diff layout; pointer cursor on everything clickable
- [x] E11 Rebase onto a branch (`git rebase [--autostash] <branch>`) from a dialog: Branches header, branch switcher, palette
- [x] E12 Diff view (`/edith/diff`, Alt+0): full diff of uncommitted / unstaged / staged changes, a commit or stash, or two revisions (optionally since they split); changed-files-only mode, file and status filters, context up to the whole file, ignore whitespace, side nav; opened from Changes, History, Stash and Branches. Reset resolves a typed revision (`HEAD~5`) once and lists first-parent history (merged-in commits optional). Top-bar branch switcher lists local branches only. Finished fetch / pull / push cards dismiss themselves (5 s, 12 s for failures, paused on hover)

## F.R.I.D.A.Y. — IDE (Find, Read, Inspect, Develop — All Yours)

Decision (2026-12-02): a separate S.T.A.R.K. module (not a tab in EDITH) that works on EDITH's repositories and shares its operation banner.

- [x] F1 Server: file hash + `expectedHash` save (409 on disk change), list files, rename, delete, `git grep` search
- [x] F2 Shell: module, routes `/friday/<view>`, shared `RepoGate`; EDITH's conflict resolver and banner link into FRIDAY
- [x] F3 Editor: tabs, CodeMirror 6 with lazy languages, CRLF/BOM preserved, read-only for binary / non-UTF-8, dirty tracking, disk sync
- [x] F4 Explorer (create / rename / delete), quick open (⌘⇧R, ⌘P), search in files (Ctrl+H), find / replace (⌘F, ⌘⌥F), go to line (⌘L)
- [x] F5 Conflicts: list of files and conflicts, F7 navigation, accept current / incoming / both / base, mark resolved
- [x] F6 Shortcut table for all platforms, listed in Settings; palette commands
- [x] F7 Conflicts moved to EDITH (`/edith/conflicts`, Alt+2; other EDITH views renumbered); editor reused without tabs; keep ours / take theirs / delete for non-text conflicts
- [x] F8 Search with surrounding lines and preview tabs; quick open with a file preview; restored tabs load after a reload; untracked folders listed file by file, resizable Changes list
- [x] F9 Go to symbol (⌘O) and next / previous member (Ctrl+Shift+↓/↑)
- [x] F10 Extensions view: Java / JSP / Prettier / XML / SQL formatters, format on save, JSP language, bracket colours, indent guides, minimap, word wrap, TODO highlight, colour preview, whitespace, Vim — all disabled by default
- [x] F11 Terminal: node-pty shells over WebSocket, sessions survive reloads, file:line links, busy indicator and finish toasts, Protocols, run selection, explorer drag, find / zoom / clear; `JARVIS_TERMINAL` exposure rule
- [x] F12 Movable panels: side panel and terminal dock left / right / bottom (no top), split zones, drag or Move menu, persisted; top-bar search button removed (⌘K palette remains)
- [x] F13 Terminal key fixes: npm's `EDITOR=vi` (which put zsh in vi mode, breaking Option+⌫ and making Shift+Tab swallow keys) and npm's PATH entries are dropped from the shell; Option / ⌘ line-editing keys sent as shell sequences; top-bar Terminal button
- [x] F14 Claude Code link: Claude in FRIDAY's terminal connects like it does to VS Code (lock file + WebSocket MCP); open file / selection / @-mention (⌘⌥K) / diff review with Accept / Reject; Claude button; palette commands
- [x] F15 GitHub Copilot: language server installed on request into the data dir, device-code sign-in, ghost-text completions (Tab / Esc / Alt+\\) as an AI extension
- [x] F16 Agent chat panel: Claude Code or GitHub Copilot CLI signed in with the user's own account (no API key), set up from the panel through the terminal; file and selection context (selection button, composer, explorer, ⋯ menu, Ctrl+Alt+L) sent with full paths and code; the agent's changes shown in the editor and the panel with Keep / Undo per change, per file and for all; streamed replies, tool calls, refused commands, model picker, history across reloads, dockable panel (Ctrl+Alt+I), palette commands
- [x] F17 Accounts menu for Claude and GitHub Copilot; portable zip bundles npm so on-request installs work without Node installed
- [x] F18 Go to symbol (⌘O) for JavaScript too: object-literal methods and properties, `X.prototype.y = function`, `exports.x =`, `const C = class`; methods inside Python/PHP/Rust classes and impls; CSS rules; a text outline for SQL, Ruby, Lua, shell and other languages without a syntax tree (and for any file whose tree finds nothing); large files parsed in full
- [x] F19 Images, PDFs, audio, video and fonts open in a viewer (zoom / fit / 100% and size for images); other binary files in a hex view that loads more on request; SVG has Code / Preview; served by `GET /api/git/repos/:id/raw` (sandboxed, no-sniff, up to 50 MB)
- [x] F20 Worktree switcher rebuilt: searchable, one row per worktree with name, branch and path (no more overlapping lines), locked / missing badges, count on the button, "Add or manage worktrees…"
- [x] F21 Zoho Services: the Zoho Services extension runs in FRIDAY as it does in VS Code. It is loaded from its installed location (VS Code's copy, a chosen folder, or a `.vsix` unpacked into the data folder) and is never copied into the repository. An extension host process supplies FRIDAY's `zcode` API and a `vscode` stub. FRIDAY shows its menu, trees with context menus and `when` clauses, forms, alerts, quick picks, input boxes, notifications with progress, output channels, settings in three scopes, tasks in the terminal, and files opened outside the repositories (`/api/zoho/files`)
- [x] F22 Java for Zoho Services: VS Code's Java language server (redhat.java) runs headless, imports the Java projects, gives diagnostics in the editor and a Problems tab, and answers the extension's `java.*` commands. The Java debugger (vscode-java-debug) resolves launch configurations as VS Code does: `$Auto` classpaths, `integratedTerminal`, argfiles. It provides gutter breakpoints that persist, a toolbar, Call Stack, Variables, a Debug Console with evaluate, F5/F9/F10/F11 keys, restart and hot code replace
- [x] F23 Zoho Services clones new projects into the folder selected in FRIDAY instead of `~/VsCode-ZohoServices`, and deploys them into its `deployment` folder. Its output channels are kept in `<data>/zoho-services/logs/*.log`, with credentials in URLs, authorization headers and password fields masked
- [x] F24 Eclipse editor keys (`editor/eclipse-keymap.ts`): ⌘D delete line, ⌘⌥↓/↑ copy lines, Shift+Enter / ⌘⌥Enter insert line below / above, ⌘⇧X / ⌘⇧Y case, ⌘⇧C and ⌘⇧/ comments, ⌘I indent, ⌘⇧P matching bracket, ⌘⇧Del delete to line end, Alt+/ completion; add-next-occurrence moved to ⌘⇧D; ⌘K stays the palette. Search results: one card per file, nearby matches share context, left-out lines counted between blocks
- [x] F25 Java navigation and refactoring (Eclipse): ⌘/Ctrl-click and F3 Open Declaration, ⌘⌥-click / Alt+F3 Open Implementation, Alt+Shift+F3 Open Type Declaration, ⌘⇧G References and Ctrl+Alt+H Call Hierarchy and F4 Type Hierarchy (both in the Output panel), Javadoc on hover, library classes opened read-only from their decompiled or attached source, ⌥⌘R / Alt+Shift+R Rename (a class's file too), ⌘1 / ⌘. Quick Fix, ⌘⇧O Organize Imports. The editor sends unsaved Java text to JDT LS (`javaDocument`), so errors show as you type; requests go through `javaRequest` (whitelisted LSP methods, paths ↔ URIs on the server)
- [x] F26 Syntax errors without a language server (`ide/syntax-lint.ts`): JSON (strict, JSONC files skipped), XML well-formedness, and Lezer error nodes for JS/TS, CSS, Python, Java, Go, Rust, C/C++, PHP, YAML; underlined, in the gutter and in the Problems tab; e2e/syntax-errors.spec.ts

### F.R.I.D.A.Y. — IDE features (done)

- [x] Change markers vs HEAD, next/previous change, peek and per-change revert
- [x] Inline blame (GET /api/friday/:repoId/blame), file at a revision (GET /api/friday/:repoId/show)
- [x] Compare with HEAD / branch / tag / commit / clipboard / local history, with restore
- [x] Bookmarks (saved, follow edits), Outline, Timeline (local history + commits), TODOs panels
- [x] Breadcrumbs, sticky scroll, recent files (⌘E), reopen closed tab, Markdown live preview, Zen mode
- [x] Palette "Editor" group, ⋯ editor menu, all keys in Settings → Editor shortcuts; vitest + e2e/friday-features.spec.ts
- [ ] Split editor (needs one EditorView per pane)
- [ ] Bookmarks and closed-tab list follow file renames
- [ ] Overall size cap for local history

## Themes

- [x] Cobalt (formerly Karen) gets a light version and a special one (red and gold on near-black)
- [x] Palettes renamed away from module names (Arctic, Ember, Amber, Orchid, Cobalt, Carbon, Circuit, Sandstone); colours unchanged, saved choices migrated
- [x] Settings opens as a dialog; a theme is previewed in a navigable mock-up and applied only on Save

## V.E.R.O.N.I.C.A. — engines

- [x] Module renamed from J.A.R.V.I.S. (id `jarvis`, URLs and `JARVIS_*` settings unchanged)
- [x] Engine picker on New connection; per-engine form (Cassandra contact points and local data centre, PostgreSQL database)
- [x] PostgreSQL: databases → schemas, schema introspection with relationships, overview, DDL, row count, read-only Data Explorer, SQL editor with cancel
- [x] Cassandra: keyspaces, tables / views / indexes / UDFs, overview, DDL, forward-paging and partition-key Data Explorer, CQL editor (BATCH)
- [x] Workspace tabs and shortcuts follow the engine (no Relationship Designer on Cassandra; MySQL-only views show a notice)
- [x] Project-local dev instances (`pg:*` on 5433, `cassandra:*` on 9043) and engine route tests
- [x] PostgreSQL visual query builder: the MySQL builder's features compiled to PostgreSQL (`query/pg-compiler.ts`; STRING_AGG, TO_CHAR, SQL/JSON paths, ILIKE / `~*`), the few without an equivalent disabled and refused with a reason; also serves the Data Explorer (replaces `pg-browse-compiler.ts`); history and saved queries record the engine
- [x] Cassandra Table Structure and Management: keyspaces (create / alter / drop; SimpleStrategy or a replication factor per data centre, durable writes, RF-above-node-count warnings, repair note), tables with a partition / clustering key designer and options, add / drop / rename columns, options, truncate, drop; secondary and SAI indexes with collection targets; materialized views (key rules checked; disabled-on-server explained); user-defined types; drop functions and aggregates. Every change previews its CQL with risk and consequences; drops of keyspaces and tables and truncates need the name typed (`query/cql-ddl.ts`, `services/cassandra-manage.service.ts`; 24 planner, 5 shared, 12 live route and 13 web tests)
- [x] PostgreSQL row editing and exports: insert / update / delete / bulk set with the MySQL preview and one-transaction apply (`$n` parameters, `FOR UPDATE` recount wrapped in a subquery, row-count check instead of LIMIT, `SET LOCAL` limits, `pg_cancel_backend`), identity and generated columns left to the server, editors for boolean, jsonb, timestamptz, arrays, uuid and bytea; CSV / JSON / SQL (INSERT) exports through a server-side cursor (`services/pg-row-changes.ts`, `db/postgres.ts`; 12 planner and export, 14 live route and 8 web tests)
- [ ] Structure changes and Manage for PostgreSQL; row editing and exports for Cassandra
- [x] ClickHouse: HTTP client (`db/clickhouse.ts`; host or URL, TLS, per-statement sessions, `KILL QUERY` cancel), introspection from `system.*` (sorting / partition keys, skipping indexes, views), overview (parts, compression, metrics, settings), visual builder (`query/clickhouse-compiler.ts`, values inlined), read-only Browse, SQL with write confirmation, DDL via `SHOW CREATE TABLE`, `count()`
- [x] Elasticsearch: client (`db/elasticsearch.ts`; user/password or `apikey`), cluster = database, indices / data streams = tables, aliases = views, mapped fields = columns (`introspection/elasticsearch-introspector.ts`), cluster-health overview, **Discover** (`services/elastic-browse.service.ts`, `features/data/elastic-browser.tsx`), ES|QL and Kibana-style console requests with read/write classification, settings & mappings JSON, `_count`
- [x] Engine nouns in the UI (index/document/field; aliases), per-engine tab names (`tabLabels`), `ddlTools` / `routines` flags hide structure editing, the database manager and empty routine groups
- [x] Tests: helper, classifier, compiler and Discover unit tests; route tests and `e2e/new-engines.spec.ts` against fake servers (`apps/server/src/test/fake-engines.ts`); `scripts/dev-clickhouse.sh`, `scripts/dev-elastic.sh`
- [ ] Verify against real ClickHouse and Elasticsearch servers (`npm run clickhouse:init`, `npm run elastic:init`) and add live route tests
- [ ] ClickHouse / Elasticsearch: structure changes in Schematics, exports, Holomap-like views for ClickHouse dictionaries

## V.E.R.O.N.I.C.A. — four tabs ✅

- [x] Seven overlapping tabs merged into four: **Overview**, **Schematics** (Schema Explorer + Table Structure + Database Management), **Holomap** (Relationship Designer), **Workshop** (Data Explorer + Query Builder, as Browse / Build / SQL-CQL modes)
- [x] Schematics: one tree; with nothing chosen, the database totals and every object (search, kind filter, sortable columns, names open the object, Create menu, row actions); a table's structure is edited in place (columns, indexes and keys, foreign keys with clickable parents and "referenced by", checks, triggers, definition); Rename, Truncate and Drop in the table header and the object menu on every engine (PostgreSQL truncate offers RESTART IDENTITY / CASCADE)
- [x] Databases, PostgreSQL schemas and Cassandra keyspaces are chosen, created, renamed and dropped from the top-bar picker ("New …" and "Manage …"); the PostgreSQL schema manager is wired in for the first time
- [x] Names follow the engine everywhere (keyspace on Cassandra, schema on PostgreSQL): empty states, history filters, Holomap, overview
- [x] Old links keep working: `/data` → Workshop Browse, `/structure` → the table in Schematics (dialog kept), `/manage` → Schematics

## E.D.I.T.H. — four tabs ✅

- [x] Ten views grouped into four tabs: **Suit-Up** (Changes, plus Conflicts while there are any), **Black Box** (History, Diff, Reset, Interactive Rebase), **Multiverse** (Branches, Remotes, Worktrees), **Armory** (Stash); Alt+1…4; a view switch inside the tab; every view in the command palette; `/edith/<view>` links unchanged
- [x] Module icon is the Git branch; modules listed FRIDAY, EDITH, VERONICA, HOMER, KAREN, and the app opens on FRIDAY
- [x] **Rebase** button in the top bar (`git rebase <branch>` into the current branch), starting on main or master

## EDITH and FRIDAY folders, Settings Save, Zoho MySQL, Stark tab names ✅

- EDITH and FRIDAY each keep their own repository (`fridayRepoId` / `edithRepoId` in `stark.edith`, version 2; version 1's single choice becomes FRIDAY's). FRIDAY's editor, terminals, extension host and Claude always follow FRIDAY's folder. EDITH defaults to FRIDAY's folder when it has Git, else a Git repository inside it.
- `GET /git/repos/:id/nested`: Git repositories inside a folder; EDITH's "Git not initialized" screen opens them.
- Settings: theme, interface scale, Stark theme and reduce motion apply only on Save (Discard / Close without saving).
- Zoho Services panel → MySQL configuration: `GET/PUT /api/zoho/db-config` (host, user, password, schema; database name and type stay `mysql`, like the extension's form).
- Stark tab names: FRIDAY Blueprints / Recon / Upgrades / Zoho Services; HOMER Vault / Comms / Reactor; KAREN Uplink / Sectors / Flight Log (plain names with the theme off).

## Module panels in FRIDAY ✅

- `dock-store` version 3: module panels `edith | jarvis | homer | karen` (off by default), default places spread over left / right / bottom, a `collapsed` list. `Zone` holds any number of panels: two keep the divider; three or more share it equally with `PANEL_MIN` and the zone scrolls; folded panels show only their header (a strip below the editor).
- `features/friday/modules/`: the Modules menu, lazy panels (nothing loads until added) reusing each module's store, and palette entries.
- Safety: VERONICA's panel asks before a write (`CONFIRMATION_REQUIRED` → Run it / Cancel / Workshop, then `confirmWrite: true`); HOMER's panel never confirms a dangerous command; no delete or discard buttons.
- VERONICA panel: Tables view (table search, `useTableData` pages of 50, `DataView.search` across every column, run on Enter) for MySQL / PostgreSQL / ClickHouse; Query view for own statements.
- EDITH panel: its own Repository picker (FRIDAY's folder, `GET /git/repos/:id/nested`, EDITH's list) and its own status / log reads; every call takes the picked target, never the active one. `repoAdded(repo, { select: false })` adds a nested repository without switching FRIDAY's folder.
- Open folder: `GET /api/git/browse?path=&hidden=` (absolute paths only, folders only, `unreadable` for macOS privacy folders) and `FolderBrowser` behind **Browse…** in `repo-dialog.tsx` for every mode; last folder in `stark.folderBrowser.last`. e2e: `folder-browser.spec.ts`.
- e2e: `friday-module-panels.spec.ts` (every panel at 1440×900 and 1280×720, all in one zone, folding), `friday-module-content.spec.ts` (EDITH commit, a nested repository in a plain folder, KAREN send), `friday-module-data.spec.ts` (MySQL write confirm, pages and search; PostgreSQL; Redis).

## Zoho uninstall, Run and Debug, JavaScript debugger ✅

- Zoho Services → Projects: `GET /api/zoho/projects`, `GET/POST /api/zoho/uninstall`, `GET/POST /api/zoho/leftovers` (`apps/server/src/zoho/uninstall.ts`). Everything goes to the Trash. The schema is never dropped; the source folder and every leftover are unticked by default. Guards refuse home, `/`, the data dir, other projects' folders and shared deployments. The server recomputes the plan and acts only on its own item ids.
- Debugging: `DebugService` (`/api/debug/socket`) owns breakpoints and exception filters (`<data>/debug/breakpoints.json`) for Java and JavaScript. JavaScript sessions speak CDP to Node (`--inspect-brk`), to an attached inspector or to Chrome. Java stays on java-debug through Zoho Services.
- FRIDAY → Field Test / Run and Debug view: launch.json, attach, Chrome; the conditional / hit-count / log breakpoint editor; watches; hover values; Set Value; Drop to Frame; Run to Line (Ctrl+R); library frames opened read-only.
- e2e: `e2e/zoho-uninstall.spec.ts`, `e2e/js-debugger.spec.ts`. Not driven end to end: Java library frames, Run to Line and Drop to Frame on a real java-debug, Chrome debugging.

## Plain folders without Git ✅

- FRIDAY opens and creates folders without running `git init` (`create` on `POST /git/repos`); `init` stays EDITH-only.
- The server serves a plain folder's status (empty), file list (a walk that lists nested repositories through `git ls-files`) and search (`git grep --no-index --exclude-standard`); Git-only routes answer 400 `not-a-repo` "Git is not initialised".
- EDITH shows "Git not initialized" for a plain folder; FRIDAY hides branch, sync and rebase controls and skips HEAD, blame and commit history.
- e2e: `e2e/plain-folder.spec.ts`.

## Stark theme toggle ✅

- [x] Settings → Appearance → **Stark theme** (on by default, kept per browser). Off: plain module names (Code, Git, Database, Redis, API), plain tab names (Overview, Schema, Diagram, Query; Changes, History, Branches, Stash), and plain welcome and terminal text. The suite stays STARK.

## H.O.M.E.R. — Redis (Hashes, Objects, Memory, Expiry & Records)

- [x] Saved Redis connections (host, port, ACL user, password encrypted at rest, default db, TLS, read-only, timeout); test before saving; sidebar list and top-bar switcher with a database picker showing key counts
- [x] Keys: incremental SCAN with pattern or plain-text search and a type filter, tree (by `:`) or list, TTL shown, "load more", bulk delete of the matching keys (confirmed)
- [x] Key detail for every type with editing: string (JSON formatting, ⌘S), hash, list, set, sorted set, stream; module types shown read-only; rename, set or remove expiry, delete; new key dialog for every type; paging for large values; binary values shown escaped and read-only
- [x] Console: redis-cli quoting (`\xHH` raw bytes), history (↑/↓, persisted), command completion, `SELECT n`, `clear`, `help`; dangerous commands (FLUSHALL, KEYS, CONFIG SET, DEBUG…) need confirmation; blocking and connection-state commands refused; read-only connections refuse every write
- [x] Server: memory, keys, clients, ops/s, hit rate, uptime, eviction, persistence, keyspace per database, slow log, every INFO field with a filter, auto-refresh
- [x] Project-local Redis for development and tests (`npm run redis:init`, port 6380, loopback, random password in `.env.test`)
- [x] New key dialog with a type dropdown and an editor per type: string, hash (field / value rows), list, set, sorted set (member / score rows), stream, JSON (RedisJSON), geo (place / longitude / latitude), HyperLogLog; all items sent at once; MULTI command errors are reported
- [x] Tests: 16 server (8 against a live Redis), 9 web, 1 end-to-end

## K.A.R.E.N. — API playground (Keys, Auth, Requests, Environments & Networking)

- [x] Requests in tabs (kept across reloads, unsaved dot): GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS; URL and query-params table kept in step; headers with on/off; auth (Bearer, Basic, API key in header or query); body (JSON with format, text with content type, URL-encoded, multipart); timeout and redirects
- [x] Sent by the server (no CORS limits); never forwards STARK's cookies; only http/https; cancel while running; readable errors (DNS, refused, TLS, timeout, blocked port, undefined variables); 10 MB response cap
- [x] Response: status, time, size, redirects; JSON tree, raw, image and sandboxed HTML preview; headers; the request as sent (secrets masked); copy and save the body
- [x] Checks without code: status, header, JSON path, body text, time, size, with equals / contains / exists / below / above / regex…
- [x] Environments and globals with `{{variables}}` (highlighted in the editor, undefined ones flagged before sending); secret values encrypted on the server and hidden in the UI (only Copy as cURL includes them); active environment in the top bar; built-ins `{{$timestamp}}`, `{{$uuid}}`…
- [x] Collections with folders in the sidebar: save (⌘S) / save as, rename, duplicate, delete; saved requests encrypted at rest
- [x] History of the last 200 requests with their responses (encrypted): filter, reopen in a tab, delete, clear
- [x] Import from cURL; copy as cURL (with the real variable values)
- [x] Tests: 8 server (against a local HTTP server), 8 web, 1 end-to-end

## Known issues and limitations

- **V.E.R.O.N.I.C.A. engines:** on Cassandra the Data Explorer is read-only; PostgreSQL enum columns are edited as text (no list of values), a partial unique index can serve as a table's row key (a write that would match more rows than chosen is refused), and SQL exports carry only the visible columns; Cassandra has no visual builder; on PostgreSQL the builder cannot CAST to unsigned or use the DATE_FORMAT specifiers `%U %u %V %X %w`, and SUBSTRING with a negative start counts from the beginning (MySQL counts from the end); Cassandra cannot count rows cheaply or jump to page N, and its cancel only stops waiting for a statement already sent.
- **H.O.M.E.R.:** after a reload, pick the Redis connection again (nothing connects on its own).
- **⌘W** closes FRIDAY's tab only in the installed app window; in a browser tab the browser keeps ⌘W, so Alt+W still works.
- **FRIDAY / EDITH:** an unignored untracked folder with thousands of files now lists them all in Changes (status uses `-uall`; add it to `.gitignore`). The JSP formatter only re-indents (no line wrapping or attribute reflow). Extension choices are stored per browser, not per server.
- **Terminal:** unavailable in the Docker image and portable zip (node-pty's native module isn't bundled / no linux-x64 prebuild); the greeting banner is not replayed after a reload; Run selection sends multi-line text without asking; Protocol suggestions read top-level build files only.
- **Claude Code / Copilot:** `getDiagnostics` returns nothing (FRIDAY has no language servers); a change shown for review cannot be edited before accepting; Copilot shows one suggestion at a time (no cycling, no partial accept) and its sign-in is shared by all JARVIS users of a server; neither works where the terminal is off.
- **Zoho Services:**
  - **Verified:** a stand-in extension with the real extension's layout and `zcode` calls covered the menu, forms, alerts, the Deployment Viewer, tasks, external files, debugging from its menu, and the Problems and Debug Console tabs. The real JDT LS and Java debugger were checked on a sample project.
  - **Not yet verified:** activating the real Zoho Services extension, which pulls with hg and writes `~/.cide` and `~/VsCode-ZohoServices`. Not exercised either: a real clone, a deployment download, or starting a product's Tomcat, which needs its database.
  - **Limitations:** Mercurial clones outside EDITH's repositories are not browsable in the explorer; their files open as external tabs. Terminals the extension opens ignore the selected worktree. Unavailable wherever the terminal is off (the Docker image and the portable zip).
- **Agent chat:** GitHub Copilot CLI support follows its documentation but is untested here (not installed on the dev machine): it runs once per message (`copilot -p … -s`), so earlier turns go as a short recap, replies are not streamed and it reports no tool calls; its sign-in is only known from a token in the environment. Conversations live in the server's memory (lost on restart). Changes the agent makes are tracked between snapshots of the folder (`git write-tree` into a temporary index, a shadow Git directory for plain folders), so a change the user makes in another program while the agent works also shows for review. Replies are rendered by a small built-in Markdown renderer.

- **Relationship diagram:** every line attaches at the middle of a table's left or right edge rather than at the specific column, so several relationships from one table share an anchor point. Lines are not editable in the diagram; foreign keys are created in Schematics. The React Flow attribution badge is left in place (their terms ask for it without a subscription).
- **Inferred relationships** are a naming heuristic and can miss or (rarely) suggest links; they are off by default and never treated as constraints.

- **Query builder:** results are capped at 1,000 rows per run (page with OFFSET). No expressions or functions other than aggregates. HAVING can test aggregates and grouped columns only. The draft itself is not autosaved (save it as a saved query to keep it).
- **Query builder with strict SQL mode:** selecting a non-grouped column beside an aggregate is flagged with a warning and a one-click fix, but not blocked; MySQL's own error is shown if it is run.
- A cancel that arrives in the instant a query finishes is ignored by design (so it can never hit the connection's next statement).

- **Read-only flag** is enforced server-side on every write path: typed SQL, row changes, structure changes and database management.
- **Typed SQL:** one statement per run, auto-committed; no multi-statement transactions (BEGIN/COMMIT are refused) and session settings don't persist between runs. No affected-row preview before a write runs. Results are capped at 1,000 rows with no paging (add LIMIT/OFFSET yourself). Only the first result set of a procedure is shown. The editor is a plain text area: no syntax highlighting or autocomplete. The read/write classifier is keyword-based; on writable connections a misclassified write would run without the confirmation prompt (read-only connections are backed by MySQL's READ ONLY session). "Edit as SQL" writes values with backslash escapes, which assumes the server's SQL mode does not include `NO_BACKSLASH_ESCAPES`.
- Only SSL with optional CA verification is supported. Client certificates (mutual TLS), SSH tunnels and Unix-socket connections are not.
- **Schematics tree:** the tree is not virtualised. Measured on a generated 300-table database (development build): opening the workspace ≈ 0.8 s, a search keystroke 2–40 ms, clearing a search (300 rows back) ≈ 37 ms. Much larger schemas (thousands of tables) are unmeasured and may want virtualisation. Definitions are shown as plain text (no syntax highlighting). Routine and trigger bodies owned by another MySQL account are shown as "hidden by privileges", as MySQL returns them. Search matches object and column names, not comments or types. Relationships list declared foreign keys only; inferred ones stay in the Holomap.
- **Exact row counts** run a real `COUNT(*)`, which can be slow on very large InnoDB tables; it is only run when asked for, under the query time limit.
- Row counts are InnoDB estimates (labelled as such), not exact counts.
- Schema metadata is fetched whole per database. Fine for hundreds of tables; very large schemas (thousands of tables) may need lazy loading.
- MySQL-compatible servers (MariaDB, etc.) are untested; queries avoid MySQL-8-only `information_schema` columns.
- **Code splitting:** the initial load is ~781 kB (240 kB gzip); the query `model` module is in it because the history recorder imports it. Tests preload every workspace, so the lazy-loading fallback itself is not covered by a test.
- **Workshop · Browse:** deep pages use OFFSET, which gets slower far into very large tables (keyset paging would avoid it). Cells show the full value of visible text columns, so a page of very large TEXT values is heavy — hide such columns or use a smaller page. Binary values show their first 24 bytes in the grid and record view (exports contain all of them). Selected-row export needs a row key and is capped by the 100-item limit per condition group (≈ 10,000 rows). Filtered counts run a COUNT(*) under the query time limit; if it times out the total is shown as "not counted".
- **Record editing:** rows are identified by the primary key, else a NOT NULL unique key; tables with neither (or a binary key) allow inserts only, and views are read-only. Staged changes live in memory and are lost on reload. Apply re-checks affected-row counts, not original values, so a concurrent edit that leaves the count unchanged is not detected. Cascade counts cover one level and same-database foreign keys only. On MyISAM a failure cannot be rolled back (the preview warns). Cancelling works by aborting the request; the shared cancel endpoint does not reach row changes. Spatial and generated columns are read-only; large binary values that the grid only previews are kept unless replaced with hex.
- **Schematics · table structure:** CHECK constraints cannot be added (they are SQL expressions) — existing ones are shown and can be dropped. Generated columns cannot be edited. Foreign keys within the same database only. Editing a column drops SRID, COLUMN_FORMAT and STORAGE, which the form does not model. No descending, functional or invisible indexes. Engine, collation and comment only at creation. SQL assumes MySQL 8 (`RENAME COLUMN`, `DROP CHECK`). A change waits at most 30 s for metadata locks and cannot be cancelled; each change is one statement because MySQL cannot roll DDL back.
- **Schematics · object changes:** on PostgreSQL the Create menu and view/routine/trigger actions of the object list still send MySQL operations, which the server refuses (as before the merge; the PostgreSQL forms in `features/manage/postgres/pg-forms.tsx` are not wired into the list yet). Routine parameters/return types do not accept ENUM, SET or CHARACTER SET clauses; no DEFINER clause; no trigger FOLLOWS/PRECEDES. Creating functions and triggers on a server with binary logging needs SUPER or `log_bin_trust_function_creators` (the dev instance refuses them, so their create/drop cycle is verified only up to MySQL's refusal). Copy structure copies neither foreign keys, triggers nor rows. Objects that depend on a renamed or dropped view/routine are not detected. Name clashes are checked case-insensitively. Sizes can lag behind because of `information_schema_stats_expiry`. COMMENT literals assume `NO_BACKSLASH_ESCAPES` is off.
- **Advanced query builder:** non-recursive CTEs only; no ORDER BY/LIMIT inside CTEs or subqueries; no window frame clauses; no GROUP BY on computed columns; subqueries in row filters only (not HAVING or CASE); correlation is equality pairs; JSON paths without quoted keys or `**`, and extracted JSON values are text (convert for numeric comparisons). Window functions and CTEs need MySQL 8.0+ / MariaDB 10.2+ and are refused with an explanation on older servers.
- **History and saved queries:** recorded by the browser after each run (only it can tell a user's run from a live poll or a grid page load). History is capped at 500 entries per connection and stays after its connection is deleted until cleared. Saved builder states that no longer fit the builder open as SQL text with a warning.
- **Overview:** the tables list is not virtualised; very large schemas (thousands of tables) are unmeasured.
- Server version is duplicated in `apps/server/package.json` and `src/version.ts`.

## Technical decisions

| Decision                                                                 | Reason                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript 6.0 rather than 7.0                                           | `typescript-eslint` 8 supports TS `<6.1`; revisit when it supports 7.                                                                                                                                                                                  |
| Tailwind v4 with CSS-variable tokens                                     | Themes become a variable swap; components use semantic utilities only.                                                                                                                                                                                 |
| shadcn-style components owned in-repo, on the unified `radix-ui` package | Full control over the design system; no generated-code drift.                                                                                                                                                                                          |
| React Router for workspaces                                              | Deep-linkable, back/forward works, one route per workspace.                                                                                                                                                                                            |
| `react-router` pinned to 7.x                                             | The spec's stack predates 8; no reason to adopt a new major mid-foundation.                                                                                                                                                                            |
| Vite dev proxy for `/api` (no CORS)                                      | Single origin for the browser; simplifies the security guard.                                                                                                                                                                                          |
| Host/Origin guard instead of auth for v1                                 | Local single-user tool; blocks DNS rebinding and cross-site requests. Auth is documented as a prerequisite for any network exposure.                                                                                                                   |
| Server bundled with esbuild                                              | Inlines `@jarvis/shared`; keeps npm dependencies external.                                                                                                                                                                                             |
| Alt+digit for workspace switching                                        | Cmd/Ctrl+digit is reserved by browsers for tab switching.                                                                                                                                                                                              |
| Structured change requests, SQL generated server-side                    | Row, structure and management changes are sent as typed operations; the server resolves names against the introspected schema, quotes identifiers, binds values and returns the exact SQL for preview. The browser never sends SQL to these endpoints. |
| Preview, then apply with `confirm: true` (and stale checks)              | Structure apply regenerates the SQL and refuses if it differs from what was previewed; row apply re-counts affected rows inside the transaction.                                                                                                       |
| Query history recorded by the browser                                    | Only the client holds the builder state and can tell a user's run from a live poll or a grid page load, which use the same endpoints.                                                                                                                  |
| Searchable `Select` replaces the native `<select>`                       | Typing filters immediately; same `<option>`/`onChange` contract, so call sites did not change.                                                                                                                                                         |
| Theme registry with per-theme `data-theme` + `data-mode`                 | Many palettes (standard + Marvel AI variants) with only token overrides; libraries that know only dark/light read `data-mode`.                                                                                                                         |
| Workspaces lazy-loaded by route                                          | Heavy dependencies (React Flow, dagre, TanStack) load only with the workspace that needs them.                                                                                                                                                         |
| No git commits made by the assistant                                     | Commits are left to the project owner unless requested.                                                                                                                                                                                                |

## Open questions for the project owner

None blocking. (The Phase 1 question about database access is resolved by the project-local dev instance.)
