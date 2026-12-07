# Development Progress

A dated log of what was built and verified. The checklist view is in [TASKS.md](../TASKS.md).

## 2026-12-04 — V.E.R.O.N.I.C.A.: PostgreSQL and Cassandra; themes renamed; Settings dialog

- **V.E.R.O.N.I.C.A.** (Views, Entities, Rows, Objects, Nodes, Indexes, Clusters & Analytics) replaces J.A.R.V.I.S. as the database module; the module id, URLs and `JARVIS_*` settings stay.
  - Connections carry an `engine` (`mysql`, `postgres`, `cassandra`). New connection asks for the engine first and shows that engine's fields.
  - PostgreSQL (`pg`): schemas in the database picker, introspection including foreign keys (Relationship Designer works), overview, DDL, counts, a read-only Data Explorer compiled to parameterised SQL, and the SQL editor (one statement per transaction, server-side cancel, cursor-limited reads).
  - Cassandra (`cassandra-driver`): keyspaces, tables, materialised views, indexes, functions and aggregates, overview (cluster, nodes, data centres, replication), rebuilt DDL, the CQL editor (BATCH as one statement), and a Data Explorer that pages forward or reads one partition.
  - Tabs, Alt shortcuts and the palette follow the engine; MySQL-only views show a notice with a way back.
  - Dev instances: `npm run pg:init` (5433) and `npm run cassandra:init` (9043); 15 live engine tests.
- **Themes:** palettes renamed (Arctic, Ember, Amber, Orchid, Cobalt, Carbon, Circuit, Sandstone) with the same colours; old ids migrate.
- **Settings** is a dialog. Choosing a theme shows a clickable mock-up of the app in it; Save applies, Cancel discards.
- **FRIDAY:** ⌘W closes the tab (installed app window); Alt+W kept.
- **HOMER:** no longer connects on its own; pick a connection.

## 2026-12-04 — EDITH Diff view and reset fixes, FRIDAY Eclipse keys, HOMER new keys of every type

- **E.D.I.T.H.:**
  - New Diff view (`/edith/diff`, Alt+0) for the full diff of uncommitted, unstaged or staged changes, a commit or stash, or two revisions (optionally since they split). It has a changed-files-only mode, file and status filters, context up to the whole file, ignore whitespace and a side list of files. Changes, History, Stash and Branches link into it. The server's diff gained `source=worktree` and `mergeBase=1`.
  - Reset: a typed revision such as `HEAD~5` is resolved to a commit once, so it no longer moves after the reset or fails with a 400; the list follows the first parent the way `HEAD~n` counts, with merged-in commits behind a checkbox; overlapping rows fixed.
  - The top-bar branch switcher lists local branches only, with a link to Branches for remote ones.
  - Finished fetch / pull / push cards leave after 5 s (12 s when failed), paused while the pointer is on them.
- **F.R.I.D.A.Y.:**
  - Eclipse key bindings in the editor (⌘D deletes the line, ⌘⌥↓/↑ copy lines, Shift+Enter / ⌘⌥Enter insert a line, ⌘⇧X/Y case, ⌘I indent, and more), listed in Settings. ⌘K stays the command palette, so Eclipse's ⌘K find-next is not bound; add-next-occurrence moved to ⌘⇧D.
  - Search results: one card per file; matches close together share their context lines instead of repeating them, and a divider counts the lines left out between blocks.
- **H.O.M.E.R.:** the New key dialog has a type dropdown and an editor per type: string, hash, list, set, sorted set, stream, JSON (RedisJSON), geo and HyperLogLog, with all items created at once. Errors of commands queued in MULTI are now reported instead of ignored.

**Verified:** `npm run verify` passes (shared 73, server 331, web 328). Checked in the browser on the isolated stack: the Diff view on a merge-heavy test repository, ⌘D / ⌘⌥↓ / Shift+Enter in the editor, search results, and creating a hash against the project-local Redis.

## 2026-12-03 — Zoho Services in F.R.I.D.A.Y.

- **Extension host:**
  - The Zoho Services extension, the same one VS Code runs, now runs inside FRIDAY under its own name.
  - The server forks a host process that loads the installed extension's starter.
  - FRIDAY's `zcode` and a small `vscode` stub take the place of VS Code's adapter.
  - It talks to the server over IPC, and the server talks to the browser over `/api/zoho/socket`.
  - The extension is loaded from where it is installed and never copied into the repository.
- **In FRIDAY:**
  - A Zoho Services view (Alt+4) with the extension's menu, the Deployment Viewer and its other trees, context menus driven by `when` clauses, and view actions.
  - Its dialogs, notifications and progress.
  - Output channels and a Problems tab in a new Output panel.
  - Its tasks in the terminal, its settings (user, workspace, and the project's `.vscode/settings.json`), and palette commands.
  - Files it opens outside the repositories appear as editor tabs.
- **Java:**
  - VS Code's Java language server runs headless with a private workspace, imports the Java projects and builds on change.
  - Compile errors appear in the editor and in Problems.
  - The Java debugger follows VS Code's launch flow, from `$Auto` classpaths and the integrated terminal to argfiles.
  - Debugging has gutter breakpoints (kept across restarts), a debug toolbar, Call Stack, Variables, a Debug Console with evaluate, VS Code's debug keys, restart and hot code replace.
- **Verified:**
  - `npm run verify` is clean, and all 44 end-to-end tests pass.
  - On a sample Java project, the real language server reported a type-mismatch error, and the real debugger stopped at a breakpoint, showed locals, evaluated an expression, stepped and ran to exit.
  - In the browser, with a stand-in extension using the real one's `zcode` calls: menu, form validation, alert, Deployment Viewer opening an external `server.xml`, a task in the terminal, F9 breakpoint, Debug from the extension's menu, stepping, Problems and Debug Console.
- **Not verified:**
  - Activating the real extension.
  - A real clone, a deployment download, or a Tomcat start (they need the company's servers and a database).

## 2026-12-03 — H.O.M.E.R. (Redis), K.A.R.E.N. (API playground), FRIDAY fixes, Karen themes

- **F.R.I.D.A.Y.:** ⌘O now lists JavaScript symbols that were missing (object-literal methods, prototype and `exports` assignments, class expressions) and works across the other languages (methods in Python/PHP/Rust classes, CSS rules, a text outline for SQL, Ruby, Lua, shell and grammars without declarations). Binary files open in a viewer (images with zoom, PDF, audio/video, fonts) or a hex view, through a new raw-file endpoint; SVG has Code / Preview. The worktree switcher is a searchable list with one clear row per worktree.
- **Themes:** Karen Light and Iron Spider.
- **H.O.M.E.R.** (`/homer/keys`, `/console`, `/server`): saved Redis connections (ioredis; passwords encrypted), key browser with SCAN, tree and type filter, editors for every type, a redis-cli style console with confirmation for dangerous commands and read-only enforcement, and a server dashboard. `npm run redis:init` starts a project-local Redis for development and tests.
- **K.A.R.E.N.** (`/karen/requests`, `/environments`, `/history`): an HTTP client sent from the server, with tabs, params, headers, auth, bodies, no-code checks, environments with encrypted secrets, collections, history and cURL import/export.
- Verified: `npm run verify` clean (707 unit and integration tests); all 44 end-to-end tests pass, including the new H.O.M.E.R. and K.A.R.E.N. flows; screens checked in the browser in the Karen, Karen Light and Iron Spider themes.

## 2026-12-03 — Relationship Designer: one table at a time

- `/relationships` now opens on a searchable list of tables with their parent and child counts. Choosing one (`?table=X`) shows only X and its related tables for the chosen option (direct parents and children, all parents, all children, everything connected), with a panel listing each relation level by level: columns, cardinality, constraint, delete rule. Clicking a table in the diagram or the panel moves to it and keeps the option; Back and a breadcrumb trail step back. The full diagram is still there as "Whole database" (`?view=diagram`), with "By table" to return.
- Verified: `npm run verify` clean; 4 new end-to-end tests (list, direct view, walking and the trail, explorer link and switching views) plus the existing 12 for the whole diagram pass.

## 2026-11-27 — Phases 7, 8 and 9 ✅ (and themes, interface scale, searchable dropdowns)

- **Phase 7 — record editing:** insert/edit forms generated from column metadata, inline cell editing with a pending-changes bar, single and bulk delete, bulk "set column". Server preview with exact statements, affected-row and cascade counts; one transaction on apply, re-checked and rolled back on any mismatch or error.
- **Phase 8 — Table Structure:** columns (add/modify/rename/drop), primary key, foreign keys, unique constraints, indexes, CHECK constraints (view/drop), CREATE TABLE view, create/rename/drop table. **Database Management:** databases, views, procedures, functions, triggers, truncate and copy table. Every change: server-generated SQL preview, risk and consequences, explicit confirmation, stale-preview detection, read-only refusal.
- **Phase 9:** query history and saved queries with folders (reopened visually); Overview dashboard from real metadata; advanced visual SQL (computed columns, CASE, subqueries, UNION, window functions, CTEs, JSON); route-based code splitting (initial load 1,165 kB → 781 kB).
- **Interface:** scale 50–150%; standard themes plus Marvel-AI themes (J.A.R.V.I.S., F.R.I.D.A.Y., E.D.I.T.H., Vision, Karen, Ultron, DUM-E, U) with Dark/Light/signature variants; every dropdown is searchable (type to filter, fixed-height scrolling list), including the top-bar connection and database pickers and the column chooser; workspace error boundary.
- **Verification:** typecheck, lint and format clean repo-wide; 73 shared + 236 server + 223 web tests and 38 end-to-end tests pass against the dev MySQL. Writes in tests go to throwaway databases, all dropped afterwards.
- **Not verified end to end:** creating functions and triggers (the dev instance has binary logging on and the account lacks SUPER, so MySQL refuses them; their SQL and error handling are tested).

## 2026-11-24 — Query Builder: typed SQL ✅

**Built**

- A Visual | SQL switch in the Query Builder. SQL mode runs any single statement typed by hand, including INSERT, UPDATE, DELETE and DDL. Reads run immediately; writes show a confirmation with the statement and warnings, then report affected rows, changed rows and the new id. "Run selection" runs only the highlighted statement; "Edit as SQL" opens the builder's generated SQL in the editor.
- New endpoint `POST …/sql/execute` with a deny-by-default classifier, required `confirmWrite`, one statement per request, a fresh session per statement, a time limit, cancel and a 1,000-row cap. Read-only connections are now enforced.

**Verified**

- Classifier unit tests, route tests against the dev MySQL (including a READ ONLY backstop test that bypasses the classifier), component tests for the editor and confirmation flow.

## 2026-11-17 — Query Builder: Live mode ✅

**Built**

- A "Live" switch on the Query Builder's results re-runs the last query every 1–30 seconds and highlights what changed: changed cells, new rows, and how many rows disappeared. Rows are matched by the main table's primary key when the result has it, otherwise by position.
- Polling is gentle on the database: one run at a time, paused while the tab is hidden or the workspace is not on screen, superseded by a manual run, switched off with a notification on any error.

**Verified**

- Unit tests for the diff (key and position matching, inserts, deletes, NULL and binary cells), component tests for the loop, and an end-to-end test where a row changed by another MySQL client appears and is highlighted within the interval.

## 2026-11-17 — Phase 6: Data Explorer ✅

**Built**

- Data Explorer workspace: table picker; header facts; virtualised grid with server-side paging, multi-sort (primary-key tie-break), global search, header filters, filter builder (AND/OR, type-aware operators), column visibility / resize / reorder (remembered per table), row and cell-range selection, copying as TSV, record view with foreign-key navigation in both directions, CSV/JSON export of all rows, the page or the selection.
- Built on QuerySpec (no new query engine); `features/data/spec.ts` turns grid state into page, count, record and export specs.
- QuerySpec: literal text-matching operators (`contains`, `notContains`, `startsWith`, `endsWith`) escaped server-side with `ESCAPE '!'`; also available in the Query Builder.
- Server: streaming export endpoint (prepared-statement stream, backpressure, one-time links, one export per connection, kill on disconnect); compiler option to lift the 1,000-row limit for exports only.
- "Browse data" in the explorer's actions and the Schema Explorer header.

**Verified**

- `npm run verify` clean: 265 tests (shared 3, server 131 incl. live MySQL, web 131).
- `npm run test:e2e`: 31 Playwright tests; 4 new against real MySQL (search incl. literal `%`, header filters, sort; record view and foreign keys both ways with back; real CSV and JSON downloads incl. selection; copying cells and remembered column visibility).
- Measured on a generated 60-column × 20,000-row table (development build): first page 0.48 s, 1,000-row page 95 ms, scrolling 60 fps (17 ms median, 28 ms p95), search 0.43 s including the 300 ms debounce.
- Visual check in dark and light themes.

**Found and fixed during verification**

- Scrolling a wide 1,000-row page ran at ~10 fps (95 ms frames): every frame re-rendered all rows and all 60 columns. Rows are now memoised with stable handlers and columns are virtualised too.
- `crypto.randomUUID` exists only on secure origins, so running a query from JARVIS opened over plain http on a LAN address threw. Execution ids now come from `getRandomValues`.
- Rows streamed by an export could be lost if they arrived in the same tick as the column definitions; the row stream is now attached before awaiting them.
- Binary/BIT primary keys reached the grid as previews and were turned into `IS NULL`, so the record view said "no longer exists" and a selected-row export could be empty. Such tables are now treated like keyless ones (page-local selection, record as loaded, no selected export), and an empty selection can never export everything.
- Keys pressed on controls inside the grid (sort buttons, menus, checkboxes) also drove the grid: Enter on a sort button opened a record. The grid now only handles keys aimed at itself.
- "Selected rows" export was narrowed by the current filters; it now writes exactly the selected rows.
- A schema refresh re-applied the filters handed over in the URL, discarding later edits.
- End-to-end form helpers matched labelled tree rows (e.g. "SupportTickets" for "Port"); they now look inside the dialog.
- A short last page showed an estimated total ("of ≈ 4"); it now pins the exact total. Incomplete filter rules no longer make the header say "Matching".

**Not done / carried forward**

- Editing (Phase 7), keyset paging for very deep pages, route-level code splitting.

## 2026-11-17 — Phase 3: Schema Explorer ✅

**Built**

- Hierarchical explorer tree (PROMPT.md §6) in the sidebar and in the new Schema Explorer workspace: tables with columns, indexes, constraints, relationships and triggers; views; stored procedures and functions with parameters; triggers. Expand/collapse, full keyboard support, search of table and column names, object-type filters, refresh.
- Right-click menu and "⋯" button with shared actions: open, show definition, show in Relationship Designer, add to query, count rows exactly, copy name / SELECT, refresh.
- Schema Explorer workspace: database overview (totals, sortable table list, tables without primary keys), and details per object with tabs; selection and tab in the URL.
- Server: CHECK constraints, routine parameters and characteristics, trigger order and definer, auto-increment and update time; `SHOW CREATE` endpoint (privilege-aware) and exact row-count endpoint (time-limited, cancellable).
- Demo schema: a CHECK constraint (`chk_item_quantity`) and a stored procedure (`contacts_by_status`).

**Verified**

- `npm run verify` clean: 227 tests (shared 3, server 119 incl. live MySQL, web 105).
- `npm run test:e2e`: 27 Playwright tests, 4 new for the explorer against real MySQL (sidebar → details, tabs, definition, reload, exact count; column search, type filter, keyboard; right-click → Relationship Designer; routines, hidden definitions, missing objects).
- Visual check of the explorer in dark and light themes, including the 256 px sidebar.
- Measured on a generated 300-table database (development build): opening the workspace ≈ 0.8 s; a search keystroke 2–40 ms; clearing a search, bringing 300 rows back, ≈ 37 ms.

**Found and fixed during verification**

- `RETURNS` and `DETERMINISTIC` are reserved words; using them as column aliases broke the whole schema read.
- Clicks and Enter inside a row's menu bubbled (through the portal, via React) to the row and the tree, so choosing a menu action also opened the row.
- Radix menus open on pointer-down or Enter, not on a synthetic click; Shift+F10 now sends Enter to the row's menu button.
- The Relationship Designer's initial fit-to-screen was cancelled by React StrictMode's effect re-run (development builds), so it never ran; the same timer now also applies a focus handed over from the explorer.
- The tree first mounted a right-click menu and a dropdown per row and its row memo never took effect: clearing a search on 300 tables took 103–156 ms. One shared right-click menu per tree, row menus mounted only while open, and stable row handlers brought it to ≈ 37 ms.
- On servers with `lower_case_table_names`, view names come back in lower case; object lookups fall back to case-insensitive matching.
- Routine bodies owned by another account come back NULL; shown as "hidden by privileges" rather than an error.

**Not done / carried forward**

- Tree virtualisation (unmeasured above 300 tables), syntax highlighting of definitions.

## 2026-11-17 — Phase 4: Relationship Visualization ✅ (and a denser interface)

**Interface scale, again.** The owner still found the UI too large at 85%. The default is now 70% (options 60 / 70 / 85 / 100%), and scales saved by earlier versions are reset to it once.

**Built**

- Pure graph model: relationships from foreign keys, junction-table detection, opt-in inferred relationships, highlight roles, join ordering; dagre-based layout with a grid for unrelated tables.
- React Flow diagram with custom table nodes and relationship lines (cardinality markers, solid vs dashed), minimap, controls, legend.
- Toolbar: find table, detail level, highlight mode, hide unrelated, merge junctions, show inferred, auto layout, fit.
- Details panel for one or many selected tables; "Add to query" hands the selection to the Query Builder.
- Demo schema gained `SupportTickets`, which refers to contacts by column name only (no foreign key), to exercise inference honestly.

**Verified**

- `npm run verify` clean: 162 tests (shared 3, server 84, web 75).
- `npm run test:e2e`: 20 Playwright tests; 9 cover the diagram against real MySQL (roles, highlight modes, focus, search, inferred, many-to-many, collapse, saved positions, hand-off to the query builder).
- Measured on a generated 300-table / 303-relationship database: first paint ≈ 0.3 s, find-and-select ≈ 0.35 s, 60 fps idle.

**Found and fixed during verification**

- Inference matched a table's own primary key to a one-to-one extension table keyed by the same column. Primary-key columns are now never inferred, extension tables are not candidate parents, and ambiguous matches infer nothing.
- Column labels on highlighted lines piled up where lines fan out; they now appear only on inferred, many-to-many and selected-to-selected links.

## 2026-11-17 — Phase 5: Visual Query Builder ✅ (and interface scale)

Built before Phases 3–4 because the owner asked for interactive querying next.

**Interface scale.** The owner reported the UI as too large. All sizes are now rem-based and scale with a single preference (75 / 85 / 100 / 115%, default 85%), in Settings and the top-bar menu.

**Built**

- **Shared:** `QuerySpec`, condition tree, aggregates, result and cell schemas.
- **Server:** identifier quoting; QuerySpec → SQL compiler validated against the schema; `QueryExecutor` (prepared statements, time limit, `KILL QUERY` cancel, typed cells); schema cache; compile / execute / cancel endpoints.
- **Web:** pure builder model with validation; query store with debounced server compilation; five builder steps (tables & joins, columns, filters, summarize, sort & limit); SQL preview; results grid with paging; add-to-query from the sidebar explorer; ⌘/Ctrl+Enter to run.

**Verified**

- `npm run verify` clean: 135 tests (shared 3, server 84, web 48).
- `npm run test:e2e`: 11 Playwright tests, including the specification's nested-condition example built visually, GROUP BY/HAVING, and cancelling a 268-million-row query from the UI.
- Screenshots reviewed at 1440×900 and 1366×768.

**Found and fixed during verification**

- The document was taller than the window, so scrolling a control into view could shift the whole app frame; the frame is now fixed to the viewport.
- `COUNT(*)`/`BIGINT` came back as text; safe integers are now numbers (oversized ones and DECIMAL stay text).
- Result headers showed wire-protocol type names (`longlong`); mapped to SQL names.

**Not done / carried forward**

- Step 7 advanced SQL, table selection from the diagram, saved queries/history.

## 2026-11-17 — Phase 2: Database Connectivity ✅

**Built**

- **Shared:** connection and database-schema contracts (Zod), `NOT_CONNECTED` error code.
- **Server:** `SecretBox` (AES-256-GCM) and key management; `ConnectionStore` (atomic, 0600 JSON file); `ConnectionManager` (mysql2 pools); MySQL error translation; `information_schema` introspection; FK-based relationship derivation with cardinality; `ConnectionService`; nine `/api/connections` endpoints; service container; pools closed on shutdown.
- **Web:** connections API module and store; connection dialog with validation and Test connection; sidebar connection list with actions and delete confirmation; top-bar connection and database switchers with schema refresh; sidebar Explorer list; Overview schema totals and table list; command-palette connection commands; session restore and session-loss handling.
- **Tooling:** `scripts/dev-db.sh` — an isolated MySQL instance on port 3307 with a seeded demo schema covering one-to-many, one-to-one, many-to-many, composite keys, a view, a trigger and a function.
- `PROMPT.md` moved into the project root.

**Verified**

- `npm run verify` clean: 91 tests (shared 3, server 55, web 33). Server tests include live-MySQL coverage of connect/test/disconnect, wrong credentials, every part of introspection, and a hostile database name.
- `npm run test:e2e`: 8 Playwright tests, including a full connect → schema → reload → switch database → disconnect flow against real MySQL, asserting the password never appears in any API response or browser storage.
- Screenshots reviewed for the dialog and the connected Overview.

**Found and fixed during verification**

- E2E data directory was resolved relative to the server's working directory, so it was not wiped between runs.
- Test-connection result was hidden below the scroll fold when SSL options were expanded; moved next to the buttons.

**Not done / carried forward**

- Read-only enforcement (no write operations exist yet), client certificates, SSH tunnels.
- Hierarchical explorer, search and metadata panels (Phase 3).

## 2026-11-17 — Phase 1: Foundation ✅

**Built**

- npm-workspaces monorepo: `apps/web`, `apps/server`, `packages/shared`; TypeScript strict everywhere; ESLint (flat config) and Prettier.
- **Shared:** workspace definitions, API error contract, health schema.
- **Server:** Express 5 app factory, validated env config, redacting JSON logger, `AppError` + sanitizing error handler, request ids, local-only (Host/Origin) guard, `GET /api/health`, production static serving with SPA fallback, graceful shutdown.
- **Design system:** token-based dark/light themes, 16 UI primitives on Radix, logo.
- **Shell:** collapsible sidebar (Connections, Explorer, Saved queries, Recent activity, Settings), top bar (connection context, search, notification centre, settings menu), workspace tab bar for the seven workspaces, status bar with live server status, command palette, global keyboard shortcuts, toasts, settings page, not-found page.
- **Working screens:** Overview shows live server facts from the API; Settings changes theme and motion preferences (persisted); every workspace route renders with an honest "no connection" state.

**Verified**

- `npm run verify`: typecheck, lint, format — clean; 36 unit/integration tests pass (shared 3, server 12, web 21).
- `npm run test:e2e`: 5 Playwright tests pass in Chromium against the live dev stack.
- `npm run build` succeeds.
- Visual check of dark and light themes via screenshots.

**Found and fixed during verification**

- Express 5 reports listen errors through the `listen` callback; the server logged "listening" before failing on `EADDRINUSE`.
- Radix `Slot` stringifies function-style `className`, which broke the active state of workspace tabs wrapped in tooltips.
- Self-referencing shadow tokens in the Tailwind theme.
- Playwright's readiness probe went through the machine's HTTP proxy; loopback is now exempted.

**Not done / carried forward**

- No database functionality of any kind yet (Phase 2 starts it).
- Web bundle is a single ~580 kB chunk (179 kB gzip); route-level code splitting is scheduled with the heavy workspaces (ERD, data grid).
- React Flow and TanStack Table are intentionally not installed until the phases that use them.
