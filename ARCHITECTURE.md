# S.T.A.R.K. Architecture

S.T.A.R.K. is the suite; **V.E.R.O.N.I.C.A.** (databases, formerly J.A.R.V.I.S.; §1–§10 describe MySQL, the engines are below) and **E.D.I.T.H.** (Git, §11) are its modules.

**Database engines.** Each connection has an `engine` (`mysql`, `postgres`, `cassandra`); the shared `ENGINES` table says which workspaces and features each has. `ConnectionManager` holds a mysql2 pool, a `pg` pool or a `cassandra-driver` client per connection; MySQL-only services call `getPool()`, which refuses other engines with `400` (`notSupported`). PostgreSQL and Cassandra have their own introspectors (`introspection/postgres-introspector.ts`, `cassandra-introspector.ts`) producing the same `DatabaseSchema` (a PostgreSQL schema or a Cassandra keyspace plays the part of a MySQL database), an `EngineTextExecutor` for typed SQL/CQL, `pg-compiler.ts` (a PostgreSQL dialect of the visual-query compiler, `compiler.ts`, used by the builder and the Workshop's Browse mode) and `CassandraBrowseService` for Cassandra's page-forward / partition reads. On the web, `moduleNav(module, engine)` filters and renumbers the workspace tabs. **ClickHouse** (`@clickhouse/client` over HTTP) and **Elasticsearch** (`@elastic/elasticsearch`) follow the same pattern: `db/clickhouse.ts` and `db/elasticsearch.ts` hold the client, literal and error helpers; their introspectors map ClickHouse databases and Elasticsearch's cluster (indices and data streams as tables, aliases as views, mapped fields as columns, `_id` the key) onto `DatabaseSchema`; `EngineTextExecutor` runs ClickHouse statements in a session named after the execution id (cancel = `KILL QUERY`) and Elasticsearch ES|QL or console requests (`parseConsoleRequest`); `clickhouse-compiler.ts` subclasses the MySQL compiler and inlines escaped literals (ClickHouse's HTTP interface has no `?` binding); `ElasticBrowseService` serves Discover. `EngineDefinition` carries the nouns (`tableNoun`, `rowNoun`, `columnNoun`…), `language`, `browseLabel`, per-engine `tabLabels` and the `ddlTools` / `routines` flags the web reads to hide what an engine lacks. Route and e2e tests drive the real clients against `test/fake-engines.ts`.

**V.E.R.O.N.I.C.A. tabs.** Four tabs, ids kept from before the merge: `overview` (Overview), `schema` (**Schematics**: `features/schema/schematics.tsx` — the object tree, `ObjectsPanel`/`CqlObjectsPanel` when no object is chosen, and per table the editable `TableStructure`/`CqlTableStructure`; table dialogs open from `?action=create|rename|truncate|drop`), `relationships` (**Holomap**) and `query` (**Workshop**: `features/query/workshop.tsx` switches Browse — the former Data Explorer — Build and SQL/CQL; the mode is kept in `sql-store` and a link can ask for one with `?mode=`). Database, PostgreSQL schema and Cassandra keyspace management lives in the top-bar picker (`features/connections/manage-databases-dialog.tsx`). The merged tabs' old URLs (`/data`, `/structure`, `/manage`) redirect (`legacyWorkspaceRedirect` in `app/paths.ts`). Package names (`@jarvis/*`) and environment variables (`JARVIS_*`) keep the original name.

Sections marked **(planned)** describe the agreed design for phases not yet built. Everything else describes code that exists. [TASKS.md](./TASKS.md) tracks which is which.

## 1. System overview

```
Browser (React SPA)  ──HTTP/JSON──▶  Express API  ──mysql2 pools──▶  MySQL servers
  Zustand stores                      routes → controllers → services
  typed API client                    ConnectionManager, Introspection, Relationships,
        ▲                             QueryCompiler, QueryExecutor
        └──── packages/shared ────────┘
              Zod schemas · types · constants
```

- **The browser never talks to MySQL** and never holds credentials after submitting them. It addresses connections by opaque id.
- **`packages/shared` is the contract.** Request/response shapes are Zod schemas; the server validates input with them and the client validates every response with them. Types are inferred from the schemas, so the two sides cannot drift.
- In development, Vite proxies `/api` to the API, so the browser sees one origin and no CORS is needed. In production the API serves the built web app itself.

## 2. Workspaces

| Package           | Responsibility                                                                 |
| ----------------- | ------------------------------------------------------------------------------ |
| `apps/web`        | UI only: components, pages, stores, API client                                 |
| `apps/server`     | HTTP API, validation, and (planned) all database access and SQL generation     |
| `packages/shared` | Schemas, types, constants (`WORKSPACES`, error codes, and later the query AST) |

`@jarvis/shared` exports TypeScript source under the `development` condition (used by tsx, Vitest, Vite dev and `tsc`) and compiled JS otherwise, so there is no build step during development.

## 3. Server

```
apps/server/src
├── index.ts          process entry: config, listen, graceful shutdown
├── app.ts            createApp(deps) — pure factory, used by tests via Supertest
├── config/env.ts     Zod-validated environment → ServerConfig
├── routes/           route table (one router per feature)
├── controllers/      HTTP ↔ service translation; no business logic
├── middleware/       request-id, local-only guard, error handler
├── errors/           AppError (code + status + safe message)
└── lib/logger.ts     structured JSON logger with mandatory redaction
```

Also present since Phase 2: `container.ts` (wires the service graph), `services/`, `db/` (connection manager, MySQL error mapping), `introspection/`, `storage/` (connection store), `security/` (secret box). Since Phase 5: `query/` (identifier quoting, QuerySpec compiler, executor). Since Phases 7–9: `query/ddl.ts` (pure DDL generator for structure changes), `services/` for row changes, structure, database management, history, saved queries and the overview, and `storage/` for history (`query-history.jsonl`) and saved queries (`saved-queries.json`) — both in the data directory, written atomically with 0600 permissions, never containing passwords or result rows.

**Request pipeline:** `helmet` → request id → local-only guard → JSON body parser → API router → error handler.

**Errors.** Code throws `AppError(code, message)`. The error handler turns it into `{ error: { code, message, details?, requestId } }`. Anything that is not an `AppError` is logged in full and returned as a generic `INTERNAL_ERROR` — stack traces and driver messages never reach the client unreviewed.

**Logging.** Every log context passes through `redact()`, which replaces values of keys containing `password`, `secret`, `token`, `key`, `credential`, etc. Logging credentials by accident is therefore not possible through the logger.

## 4. Web app

```
apps/web/src
├── main.tsx               entry
├── app/                   route table, paths, workspace icon map, lazy-workspaces (route-level code splitting)
├── components/ui/         design-system primitives (Button, Dialog, Tooltip, …)
├── components/layout/     AppShell, Sidebar, TopBar, WorkspaceTabs, StatusBar, CommandPalette
├── components/brand/      logo
├── features/<feature>/    one folder per feature: overview, schema, erd, query, data (+ data/editing), structure, manage, history, saved, system …
├── pages/                 routed screens
├── stores/                Zustand stores (ui, system, notifications)
├── api/                   typed fetch client + per-feature API modules
├── hooks/ · lib/          shared hooks and utilities
└── styles/index.css       design tokens + Tailwind theme
```

- **Navigation:** React Router. Each workspace is a route (`/overview`, `/schema`, `/relationships`, `/query`, `/data`, `/structure`, `/manage`), defined once in `packages/shared` (`WORKSPACES`) and consumed by the tab bar, command palette, shortcuts and settings page.
- **State:** Zustand. `ui-store` (theme, interface scale, sidebar; persisted to `localStorage`), `system-store` (API health), `notification-store` (session notification log).
- **API client:** `apiRequest(path, { schema })` validates responses, applies a timeout, and normalises all failures into `ApiClientError` with a machine-readable `code`.
- **Themes:** `lib/themes.ts` is the registry (standard themes plus Marvel-AI families, each with variants). The root element carries `data-theme` (which palette) and `data-mode` (dark/light, for libraries and the `dark:` variant); `styles/index.css` holds only token overrides per theme. Interface scale (50–150%) sets the root font size, and every size is in rem.
- **Code splitting:** workspaces are loaded on first use (`app/lazy-workspaces.tsx`) inside a Suspense boundary and a `WorkspaceErrorBoundary` that offers a reload if a chunk fails to download.
- **Health monitor:** polls `/api/health` (15 s online, 4 s offline), drives the status bar and notifies on connectivity changes.

## 5. Design system

Tokens are CSS variables in `styles/index.css`, mapped into Tailwind v4 via `@theme inline`. Components use only semantic utilities (`bg-surface`, `text-fg-muted`, `border-border-strong`, `text-accent`) — never raw palette colours — so themes are a variable swap.

- **Colour:** dark-first graphite surfaces (`bg` → `surface` → `surface-raised` → `surface-overlay`), one restrained cyan accent, three semantic tones (success, warning, danger). A light theme is provided.
- **Type:** Inter (UI) and JetBrains Mono (data, SQL, identifiers), self-hosted via Fontsource.
- **Scale:** every size is in rem and the root font size is `16px × --ui-scale`, so one preference (Settings → Interface scale: 60 / 70 / 85 / 100%, default 70%) scales text, controls and spacing together. Do not introduce px sizes in components.
- **Shape:** tight radii (3–9px), 1px borders, two elevation levels (`shadow-raised`, `shadow-overlay`).
- **Primitives:** shadcn-style components built on Radix, owned in `components/ui/`: Button, Input, Badge, Kbd, Tooltip, Dialog, DropdownMenu, Popover, Command, Switch, SegmentedControl, Separator, Spinner, StatusDot, EmptyState, Toaster.
- **States:** `EmptyState` is the single pattern for empty/unavailable content. A feature that is not yet available shows an honest empty state, not a disabled or decorative control.

## 6. Connections and schema (Phase 2)

```
ConnectionService ──▶ ConnectionStore   <dataDir>/connections.json, passwords AES-256-GCM encrypted
        │        └──▶ SecretBox         key from JARVIS_SECRET_KEY or <dataDir>/secret.key (0600)
        ├──────────▶ ConnectionManager  one mysql2 pool per open connection id
        └──────────▶ schema-introspector  information_schema → DatabaseSchema
                         └─ relationships   FK constraints → relationships + cardinality
```

- **Profiles vs sessions.** A profile is saved settings; a session is an open pool held by the server process. Several connections can be open; the UI has one _active_ connection and one active database. The browser persists only the active connection id and last-used database names.
- **Pools** (5 connections) return dates and big numbers as strings (no silent rounding or timezone shifts) and have `multipleStatements` disabled.
- **Introspection** runs eight parallel `information_schema` queries per database, each with the schema name as a bound parameter, and assembles tables, columns, primary keys (in key order), indexes, foreign keys, routines and triggers. `TABLE_ROWS` is surfaced as `rowEstimate` because InnoDB only estimates it.
- **Relationships** are derived only from declared foreign keys. A relationship is `one-to-one` when its FK columns exactly match a full-column unique index or the primary key of the child table; otherwise `many-to-one`. Inferred (name-based) relationships do not exist yet; when added they will carry a different `source` so they can never be mistaken for constraints.
- **Session loss.** If the server restarts, sessions are gone. The web app reloads profiles whenever the API comes back online and clears a stale active connection; a `NOT_CONNECTED`/`DB_CONNECTION_FAILED` response during use does the same and notifies the user.

## 6a. Schematics: tree and details (Phase 3)

```
DatabaseSchema ──▶ tree-model.buildTree(filter) ──▶ flattenVisible(open) ──▶ <SchemaTree> (sidebar | workspace)
                                                                                 │ onOpen(object, section)
                        /schema?object=<kind>:<name>&tab=<section> ◀─────────────┘
                                   └─▶ <Schematics> ──▶ details by kind ──▶ GET …/objects/:kind/:name/ddl
                                                                             └─▶ POST …/tables/:table/count
```

- **`tree-model.ts` (pure).** Builds the §6 hierarchy from the loaded schema and applies search (object names, optionally column names) and kind filters; reports which nodes must open to reveal matches. Node ids are path-like and stable, so expansion state survives a schema refresh. Shared helpers (key markers per column, relationships in/out, constraint lists, signatures) also feed the details panel.
- **`SchemaTree`.** A flat list of `treeitem`s with `aria-level/posinset/setsize` and roving tabindex. Each tree (sidebar, workspace) keeps its own search, filters and expansion, keyed by connection and database; while searching, expansion starts from "reveal the results" and the normal state is left untouched. Rows are memoised and receive handlers that never change identity, so a change re-renders only the rows it affects. There is one right-click menu per tree (told which row was clicked as it opens), and a row's "⋯" dropdown is mounted only while open. Menus are portalled but React events still bubble to their React ancestors, so menu content stops clicks and keys from reaching the row or the tree's key handler.
- **Object actions** (`use-object-actions.ts`) are one list rendered as a right-click menu and as a "⋯" dropdown (keyboard: Shift+F10 / Menu key). The Holomap hand-off sets a pending focus that the designer consumes after its own reset and initial layout.
- **URL as state.** The chosen object and tab live in the query string, so views can be linked, reloaded and navigated with back/forward. An object that no longer exists after a refresh shows a "not found" state.
- **Server side** (`services/schema-object.service.ts`). Names are resolved against the introspected schema (exact, then case-insensitive for servers with `lower_case_table_names`) before `quoteIdentifier()` puts them into `SHOW CREATE` or `COUNT(*)`. Privilege errors and NULL routine bodies become `ddl: null`. Counts reuse the query executor's time limit and `KILL QUERY` cancellation.
- **Introspection additions.** CHECK constraints are read through `optionalQuery()`: a server without `information_schema.CHECK_CONSTRAINTS` (MySQL < 8.0.16) or with different columns (MariaDB) yields none instead of failing the schema read. Aliases avoid reserved words (`RETURNS`, `DETERMINISTIC`).

## 6b. Workshop: Browse mode (Phase 6)

```
grid state (DataView) ──spec.ts──▶ page QuerySpec ──▶ query/execute ──▶ one page of rows
                         │         count QuerySpec (only when filtered) ──▶ COUNT(*)
                         │         record QuerySpec (by primary key)
                         └──────▶ export QuerySpec ──▶ POST exports ──▶ one-time GET ──▶ streamed CSV/JSON
```

- **No second query engine.** Browse mode describes what it needs as QuerySpecs (`features/data/spec.ts`, pure and unit-tested), so table/column validation, identifier quoting and bound parameters are the query builder's. Each spec is also checked against the shared `querySpecSchema` in tests.
- **Stable paging.** The user's sort is always followed by the primary key, so `ORDER BY … LIMIT … OFFSET` can't repeat or skip rows between pages. Tables and views without a key are labelled as such, and their selection is page-local.
- **Fetched columns.** Only visible columns plus the key are read; hidden wide text/blob columns cost nothing. The record view reads the full row by key.
- **Filters.** Global search is an OR of literal `contains` over text, numeric and temporal columns (chunked into groups of 100; binary, JSON, spatial and bit columns are skipped). Header filters accept `=`, `!=`, `>`, `>=`, `<`, `<=`, `a..b`, `NULL`, `!NULL`, otherwise "contains" (text) or "equals" (numbers). Values for numeric columns are validated first (MySQL would compare `int = 'abc'` as 0) and sent as text, so no digit is lost. Search, header filters and the filter builder (AND/OR rules) are ANDed.
- **Requests.** Search and header filters are debounced (300 ms); a superseded page or count request is aborted, which also kills its query on the server, so typing never piles statements onto the 5-connection pool. The count runs only when the filter changes, never on paging; unfiltered tables show the InnoDB estimate (or an exact count on request), and a short last page pins the exact total.
- **Grid.** TanStack Table v8 manages column sizing; rows and columns are virtualised with TanStack Virtual; rows are memoised with stable handlers, so scrolling mounts new rows without repainting old ones (measured 60 fps on 60 columns × 1,000 rows). Column order, visibility, widths and page size persist per table in `localStorage`; filters do not (they can contain data values).
- **URL.** `?table=` and, for foreign-key hand-offs, `?where=` (validated on read) — back/forward retrace navigation along relationships.
- **Exports** stream from the server (§ API) to a one-time link opened by the browser, so files of any size go straight to disk.

## 6c. Record editing (Phase 7)

```
grid / form / bulk dialog ──▶ pending-store (in memory) ──Review──▶ changes/preview ──▶ statements + affected-row counts + warnings
                                                          └─Apply (confirm, expected counts)──▶ one transaction ──▶ results / rollback
```

- Changes are typed operations (`insert`, `update`, `delete`) keyed by `rowIdentity(table)` — the primary key, else a NOT NULL unique key — computed by the same shared function in browser and server.
- **Preview** builds the parameterized statements, counts the rows each will touch (and one level of ON DELETE CASCADE / SET NULL / RESTRICT children), and warns about vanished rows, duplicates, non-transactional engines and triggers.
- **Apply** runs every change in one transaction. Each change's rows are re-counted `FOR UPDATE` and compared with the counts the user saw; any mismatch or MySQL error rolls back and names the failing change (`CONFLICT` / `DB_QUERY_FAILED`).

## 6d. Structure and object changes (Phase 8; in Schematics and the top-bar database manager)

- **Structured changes only.** Both workspaces send a typed change (`packages/shared/src/schemas/structure.ts`, `manage.ts`). The server resolves every existing name against the introspected schema, quotes identifiers with `quoteIdentifier`, validates column types against a whitelist grammar, escapes literals, and generates the DDL (`query/ddl.ts` is pure and unit-tested; editing a column with nothing changed reproduces `SHOW CREATE TABLE` byte for byte).
- **Preview → apply.** `preview` returns the statements, a risk level (`safe`/`caution`/`destructive`) and plain-language consequences; `apply` requires `confirm: true`. Structure apply regenerates the SQL from the current schema and answers `409` with the new SQL if it differs from what was previewed. Drops of tables and databases need the name typed, checked on the server too.
- User-written bodies exist only where MySQL requires one (view SELECT, routine and trigger bodies). A view body must classify as exactly one read-only SELECT.
- After any apply the server schema cache is cleared and the browser reloads the schema, so every workspace sees the change.

## 6e. History, saved queries and overview (Phase 9)

- **History** is recorded by the browser once per finished, failed or cancelled builder run (visual or SQL) and stored server-side, capped at 500 entries per connection. Passwords in SQL (`IDENTIFIED BY`, `SET PASSWORD`, …) are masked before storage.
- **Saved queries** keep the SQL text and, for visual queries, the builder state as `{ version, state }`. Reopening renumbers ids and runs `normalizeBuilderState`, which fills defaults at every level; a state that no longer fits opens as SQL with a warning.
- **Overview** reads each section separately; sections the account may not read are listed as unavailable rather than failing the page. No estimated or invented figures.

## 7. Visual query builder (Phase 5)

```
Builder UI ──QuerySpec──▶ compile endpoint ──▶ compiler ──▶ { sql, params, displaySql } ──▶ SQL preview
     │                                             ▲ validates against cached DatabaseSchema
     └────QuerySpec + executionId──▶ execute ──▶ compiler ──▶ QueryExecutor ──▶ MySQL (prepared statement)
                                     cancel  ──────────────▶ KILL QUERY <thread>
```

- **Editing model vs wire format** (`apps/web/src/features/query/model.ts`). The UI edits a `BuilderState` whose clauses refer to tables by node id, so renaming an alias or removing a table updates every dependent clause. Pure functions transform it; `validate()` reports what is incomplete; `toSpec()` produces the `QuerySpec` only when it is valid.
- **Compiler** (`apps/server/src/query/compiler.ts`). Every table and column must exist in the schema the server introspected; identifiers are emitted only through `quoteIdentifier()`; every literal becomes a `?` parameter. The only values written into SQL text are `LIMIT`/`OFFSET` (schema-validated integers), fixed keywords, and the `GROUP_CONCAT` separator (restricted by the schema to characters safe in a string literal under any SQL mode). `displaySql` inlines escaped values for reading; the builder never executes it. "Edit as SQL" copies it into the SQL editor, where it runs as typed SQL with the same results (tested), assuming the server's SQL mode does not include `NO_BACKSLASH_ESCAPES`.
- **Executor** (`apps/server/src/query/executor.ts`). Runs the statement as a server-side prepared statement on a dedicated pooled connection, so its MySQL thread id is known. Time limit: a `MAX_EXECUTION_TIME` optimizer hint, backed by a server timer that issues `KILL QUERY` (for servers that ignore the hint). Cancel: `KILL QUERY` from a second connection — it stops the statement and keeps the session. Closing the browser tab or aborting the request cancels the query too.
- **Schema cache.** `ConnectionService` keeps the last schema read per connection and database, so the SQL preview compiles on each edit without touching MySQL. It is refreshed whenever the client reloads the schema and dropped on disconnect.
- **Result size.** `LIMIT` is mandatory and capped at 1,000 rows per run; the result panel pages with `OFFSET`. The SQL shown is always exactly what runs — the server never silently rewrites a query.
- **Typed SQL** (`services/sql.service.ts`, `QueryExecutor.executeText`, `packages/shared/src/schemas/sql.ts`). The Workshop's SQL mode sends statement text to a separate endpoint; the QuerySpec endpoints still accept no SQL. Guards: one statement per request (`multipleStatements` stays off in the driver); a deny-by-default classifier decides read vs write, and writes need `confirmWrite` (the UI shows the statement and warnings first); transaction control and session settings are refused. Each statement runs as text (not prepared) on a pooled connection that is **destroyed afterwards**, so session state — variables, temporary tables, an open transaction — never leaks into later queries. Time limit: `SET SESSION max_execution_time` for SELECTs plus the `KILL QUERY` timer for everything (a killed write is rolled back). Rows are streamed and reading stops at 1,000 (`KILL QUERY` stops the rest). After DDL or `CALL` the schema cache is dropped and the client reloads the schema.
- **Live mode** (`features/query/live.ts`, `use-live-polling.ts`). Re-runs the last executed spec on an interval (1–30 s), one run at a time — the next is scheduled only when the previous one has finished — and only while the Workshop's Build mode is on screen and the browser tab is visible. Polls are quiet (the current rows stay up) and abortable; a manual run supersedes one in flight, and any error turns Live off with a notification. Each new result is diffed with the previous one: rows are matched by the main table's primary key when a single-table result includes it (so an insert at the top doesn't mark every row changed), otherwise by position; changed cells and new rows flash. MySQL has no push notifications for query results, so "live" means at most one interval behind.
- **Not implemented** (and not offered in the UI): subqueries, EXISTS, UNION, CASE and other scalar expressions/functions, window functions, CTEs, JSON functions; saving queries and history (Phase 9).

## 8. Relationship diagram (Phase 4)

`apps/web/src/features/erd/` — everything is derived client-side from the `DatabaseSchema` already loaded.

- **`graph.ts` (pure).** `buildGraph()` turns the schema into drawable relationships with an explicit `source`: `foreign-key` (declared constraint), `many-to-many` (two constraints through a detected junction table, when merging is on) or `inferred` (opt-in naming heuristic). `computeHighlight()` works out roles (selected / parent / child / both / connected) and which lines to emphasise for a selection and mode. `joinOrder()` orders a selection so the query builder can join it by foreign key.
- **Junction detection:** exactly two foreign keys to two different tables, whose columns cover the primary key, and no other columns.
- **Inference rules (conservative):** a non-key column with the same name and type as exactly one other table's own single-column primary key, or `<table>_id` matching a table keyed by `id`. Bare `id` columns, primary-key columns, columns already in a foreign key, and ambiguous matches infer nothing. Inferred links are dashed, labelled, explained in the details panel, and never used outside the diagram.
- **`layout.ts`.** dagre, left to right (parents before children); tables without relationships are packed into a grid beneath. Node sizes are computed from column counts (`sizes.ts`, in rem) before rendering, so layout needs no measuring pass.
- **Rendering.** React Flow with a custom table node and relationship edge. Highlight state lives in `erd-store`; each node and edge subscribes to just its own entry, so a selection change re-renders only what changed. Above 60 tables only on-screen elements are rendered, and large schemas start in a compact detail level.
- **Persistence.** View preferences and hand-arranged positions (per connection and database, most recent 20) are kept in `localStorage`. Nothing is written to the database.

## 9. Security model

### Implemented

- API binds to `127.0.0.1` by default.
- **Host/Origin guard** (`middleware/local-only.ts`): rejects requests whose `Host` is neither loopback nor a configured public origin (`JARVIS_PUBLIC_ORIGIN`, or the URL a hosting platform injects) — the DNS-rebinding defence — and requests whose `Origin` is not an allowed origin (CSRF defence). `GET /api/health` skips the Host check so platform probes work.
- **Sign-in (single account)** (`security/session-auth.ts`, `routes/auth.routes.ts`): enabled by `JARVIS_AUTH_PASSWORD`, and mandatory when binding to a non-loopback interface or setting a public origin (startup fails otherwise). Credentials are compared in constant time over SHA-256 digests. Sessions are stateless HMAC-SHA256-signed cookies (`HttpOnly`, `SameSite=Strict`, `Secure` when served over https) with an expiry (`JARVIS_SESSION_TTL_HOURS`, default 12). The signing key is derived from the server key plus the credentials, so changing the password signs everyone out. Failed logins are throttled per client IP (10 per 15 minutes; `JARVIS_TRUST_PROXY` makes the IP correct behind a proxy). Everything under `/api` except `/health` and `/auth/*` requires a session; the static web app is public so the sign-in screen can load.
- `helmet` security headers; `x-powered-by` disabled; 2 MB JSON body limit.
- Environment validated at startup; sanitized error responses; redacting logger.
- **Credentials.** A password is sent once over the loopback API, encrypted with AES-256-GCM (random 96-bit IV, connection id bound as additional authenticated data so ciphertext cannot be moved between records), and written to `connections.json` (0600, atomic rename) in the data directory (0700). It is decrypted only inside `ConnectionService` to hand to the driver. No API response contains it; tests assert this at the HTTP, file and browser-storage level.
- **Strict input validation** with shared Zod schemas. Validation errors return paths and messages, never the rejected values.
- **Parameterized metadata queries**; no identifier interpolation anywhere in Phase 2.
- **Connection errors** are translated to actionable messages that name only host and port.
- **No arbitrary SQL.** The query builder sends a typed QuerySpec; the server validates identifiers against the introspected schema, quotes them, and binds every value as a prepared-statement parameter (see §7). Covered by injection tests at the compiler and HTTP level.
- **Query time limit and cancellation** (default 30 s, `JARVIS_QUERY_TIMEOUT_MS`); result size capped per run.

### Limitations of the credential storage (local-development scope)

- The key file lives beside the encrypted data. This protects against casual disclosure (a copied or backed-up `connections.json`, shoulder-surfing a config file), **not** against an attacker who can read the user's home directory. Setting `JARVIS_SECRET_KEY` from a secret manager separates key and data; OS keychain integration is the planned upgrade.
- Decrypted passwords exist in server memory while a pool is open (mysql2 needs them to open new pooled connections).
- Losing the key makes stored passwords unrecoverable; JARVIS reports this and asks for the password to be re-entered.
- The CA certificate and all non-password settings are stored in plain text.

### Destructive operations

Record, structure and management changes all follow preview → explicit confirmation → apply, with stale checks (re-counted rows for record changes, regenerated SQL for structure changes) instead of a server-issued token. Typed SQL confirms writes in the client and requires `confirmWrite`, but does not show affected-row counts before running.

### Read-only connections

Enforced on the server for every write path — typed SQL, record changes, structure changes and database management (`READ_ONLY`). For typed SQL, any statement the classifier does not prove to be a read is refused with `READ_ONLY`, and every statement runs in a `SET SESSION TRANSACTION READ ONLY` session, so MySQL itself refuses a write the classifier missed (temporary tables excepted, as MySQL allows them). It is a safety net, not a privilege system — the MySQL account's grants remain the real boundary.

### Typed SQL and sign-in

Anyone who can sign in can run any statement the MySQL account is allowed to run, including DDL and `DROP`. When JARVIS is reachable from other machines, connect with an account whose grants match what those users should be able to do, or mark the connection read-only.

### E.D.I.T.H. and F.R.I.D.A.Y. run git and edit files on the server

A signed-in user can point E.D.I.T.H. at **any folder the server process can read** and run git there, and can clone into any folder it can write. Treat sign-in as shell-level access to the server account's files, and run the server as an account that should have exactly that.

- Git is spawned without a shell, arguments as an array; revisions, ref names and paths are validated (no leading `-`, no whitespace in revisions, paths must stay inside the working tree and out of `.git`). Clone refuses `ext::` URLs and `protocol.ext.allow=never` is set for every command.
- Git never prompts: `GIT_TERMINAL_PROMPT=0`, ssh in `BatchMode`, editors replaced. Credentials come only from the server account's own credential helpers and ssh keys; EDITH stores none.
- **Repository hooks run** on commit, merge, rebase and so on, as they would in a terminal — opening an untrusted repository and committing in it runs that repository's hooks as the server account. "Skip hooks" on the commit box passes `--no-verify`.

### Required before multi-user use

Multiple user accounts and per-user authorization over connections (today one shared account sees everything), TLS when not behind an https proxy, a managed secret store (KMS/keychain), audit logging, and per-user isolation of saved connections, queries and history. None of this exists today.

## 10. Testing strategy

| Layer           | Tool                           | Scope                                                                                                                                                   |
| --------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit            | Vitest                         | Pure logic (shared schemas, logger redaction, utils, QuerySpec compiler, DDL generator, builder-state normaliser, git graph, rebase plan, hunk patches) |
| API integration | Vitest + Supertest             | `createApp()` in-process: routes, errors, security guard                                                                                                |
| Component       | Vitest + React Testing Library | The routed app in jsdom with `fetch` stubbed                                                                                                            |
| End-to-end      | Playwright                     | Real browser against the real dev stack                                                                                                                 |

Tests that write create a throwaway database (`jarvis_<feature>test_<id>`, `jarvis_e2e_<id>`) and drop it afterwards; `jarvis_demo` is only ever read. MySQL-backed tests (server integration and end-to-end) run against a project-local MySQL instance created by `npm run db:init` and are skipped when it is not set up. End-to-end tests start their own stack on ports 5183/4320 with a throwaway data directory.

## 11. E.D.I.T.H. — the Git module

```
EdithWorkspace (views: changes, conflicts, history, branches, remotes, worktrees, stash, rebase, reset)
  edith-store (zustand) ── api/git.ts ──HTTP──▶ /api/git ── GitService ── runGit ──spawn──▶ git
                                                              │            (no shell, per-repo mutex)
                                                              └─ RepoStore (repos.json) · GitJobs (network ops)
```

- **Shell.** `MODULES` (in display order: FRIDAY, EDITH, VERONICA, HOMER, KAREN; `/` opens FRIDAY), `EDITH_TABS` and `EDITH_VIEWS` in `packages/shared/src/constants/modules.ts` drive the module switcher, tabs, Alt+digit shortcuts and command palette. Each module and tab carries a plain name (`plainName`, `plainLabel`) beside its Stark one; `lib/names.ts` (`useNames()` in components, `names()` elsewhere) picks one from the **Stark theme** setting in the UI store, and `moduleNav(…, stark)` renames the tabs. EDITH has four tabs (Suit-Up, Black Box, Multiverse, Armory), each grouping views; every view keeps its own `/edith/<view>` route, the tab bar marks a tab current on any of its views (`alsoActiveAt`), and `EdithWorkspace` shows a view switch when the tab has more than one (Conflicts only while there are conflicts). `useActiveModule` derives the module from the URL (falling back to the last one used on suite pages such as Settings).
- **Runner** (`apps/server/src/git/runner.ts`). Every command gets `-c core.quotepath=off -c color.ui=false -c protocol.ext.allow=never`, a non-interactive environment (`LC_ALL=C`, no prompts, `GIT_EDITOR=true`), an output cap and a per-repository lock so two commands never race on the index. Common failures (dubious ownership, missing identity, authentication) become clear messages.
- **Parsing** (`git/parse.ts`) reads machine formats only: `status --porcelain=v2 -z`, `log` with record/field separators, `for-each-ref` with NULs, `worktree list --porcelain -z`, unified diffs.
- **Status** uses `--untracked-files=all`, so an untracked folder is listed file by file rather than as `dir/`; it also inspects the git directory for operations in progress (merge, rebase, cherry-pick, revert, bisect), the rebase step and stopped commit, and a pending message.
- **Staging of hunks and lines** is done in the browser: `buildHunkPatch` rebuilds a minimal patch from the parsed hunk (unpicked deletions become context; in reverse, unpicked additions do) and the server applies it with `git apply --cached` (or to the working tree for discard).
- **Network operations** (clone, fetch, pull, push) run as jobs: the request returns a job id, the client polls progress (git's `\r` progress lines are folded) and can cancel.
- **Operations that may stop** (merge, cherry-pick, revert, rebase) report `stopped` from the repository's state afterwards, not git's exit code (a rebase pausing at `edit` exits 0). The operation banner offers continue (optionally with an edited message), skip and abort.
- **Interactive rebase without an editor.** The client builds the todo list (oldest first). The server checks every commit in the range appears exactly once and refuses merges, writes the todo to `<git-dir>/stark-rebase/` and runs `git rebase -i` with `GIT_SEQUENCE_EDITOR` copying it in. Reworded and squashed messages are applied by an `exec git commit --amend -F <file>` step after the commit, so no editor is ever opened.
- **History graph** (`features/edith/graph.ts`) lays out lanes from parent hashes alone; each lane remembers the commit it waits for.
- **Conflicts view** (`/edith/conflicts`) lazy-loads FRIDAY's `conflicts-workspace` so CodeMirror stays out of the EDITH chunk. It opens the selected file as a FRIDAY buffer without a tab (`openBuffer`); leaving releases it — a clean buffer is dropped, a dirty one becomes a FRIDAY tab so no edit is lost. `?file=&line=` deep links come from the Changes view and the banner.
- **Worktrees.** Every repository route accepts `?worktree=<path>`, validated against `git worktree list`, so each view can act on any worktree of the repository.

## 12. F.R.I.D.A.Y. — the IDE module

```
FridayWorkspace ── RepoGate (shared with EDITH: repository, status polling, gates)
  └ FridayIde: explorer | search | extensions · EditorPane (tabs, one CodeMirror view) · QuickOpen · SymbolPicker
      friday-store (zustand, persists open tabs) ── api/git.ts ── /api/git/repos/:id/{files,file,search}
```

- **Same repositories, same target.** FRIDAY reuses EDITH's store for the repository, worktree and status, so a conflict started in EDITH shows up in FRIDAY and the operation banner (continue / skip / abort) is shared.
- **One editor, many buffers.** A single `EditorView` swaps `EditorState`s kept per buffer (`editorStates`), so each tab keeps its undo history, selection and scroll. Dirty means "differs from the last saved text" (`Text.eq`), so undoing back to the saved text clears it. Languages load lazily from `@codemirror/language-data`. CodeMirror lives in the FRIDAY chunk only (EDITH and the palette import the store dynamically).
- **Restored tabs** are persisted as paths only; `ensureLoaded` reads a tab's file when it is shown after a reload (reads are de-duplicated per buffer).
- **Preview tabs.** Moving through search results opens files in a single italic preview tab that is replaced by the next one; editing, double-clicking or opening explicitly keeps it.
- **Files faithfully.** CRLF is kept through CodeMirror's `lineSeparator`; a UTF-8 BOM is stripped for editing and written back; non-UTF-8 and binary files open read-only.
- **No lost work.** Reads return a SHA-1 of the bytes; saves send it as `expectedHash` and the server answers 409 if the file changed (or appeared/disappeared) on disk. EDITH bumps a version after every command; FRIDAY then (and on window focus) re-checks open files: clean ones reload, dirty ones show "changed on disk" with Reload / Keep mine. Closing a dirty tab and leaving the page both ask first.
- **Search.** File names come from `git ls-files --cached --others --exclude-standard` (50 000 max) and are ranked in the browser by a fuzzy matcher (consecutive and word-start bonuses; `file:line:col` jumps). Content search is `git grep --untracked -I --null -n --column` (fixed string by default; `-i`, `-w`, `-E` and `:(glob)` include filters), capped at 2 000 matches and 200 per file; the byte column is converted to a character column. With `context=N` git's `--context` lines are attached to each match as `before`/`after`. Quick open previews the selected file (the open buffer's text, or a fetched read) beside the list.
- **Symbols** (⌘O, Ctrl+Shift+↓/↑) come from the Lezer syntax tree (`editor/symbols.ts`: classes, interfaces, enums, constructors, methods, functions, fields, Markdown headings); languages without a tree, and JSP scriptlets, fall back to a regex outline.
- **Extensions** (`features/friday/extensions/`). A static registry; enabled ids and settings live in a persisted zustand store (`stark.extensions`, all off by default). Editor add-ons are one `Compartment` reconfigured on every open state when the set changes; heavy ones (minimap, Vim) and formatters are dynamic imports. Formatters (prettier + prettier-plugin-java — tree-sitter WASM, which is why the CSP allows `'wasm-unsafe-eval'` — @prettier/plugin-xml, sql-formatter, and an in-house JSP re-indenter that only changes leading whitespace) return text that is applied as a minimal change, so undo and the cursor survive. Save runs format-on-save, trailing-whitespace and final-newline steps first.
- **Conflicts** (shown in EDITH's Conflicts view). `conflict-markers.ts` parses `<<<<<<<` / `|||||||` (diff3) / `=======` / `>>>>>>>` regions; a CodeMirror state field decorates each region (colours per side) and inserts an action bar (Accept current / incoming / both / base). Navigation (F7 / Shift+F7) moves between regions; "Mark resolved" runs `git add` through EDITH's resolve endpoint once no markers are left and the file is saved.
- **Shortcuts.** `features/friday/shortcuts.ts` is a single table that drives the key handling and the list in Settings. `Mod` is ⌘ on macOS and Ctrl elsewhere; keys are matched by `KeyboardEvent.code`, so layouts and ⌥-symbols on macOS do not matter. A capture-phase listener, active only while FRIDAY is mounted, runs before CodeMirror and the browser (so Ctrl+H and Ctrl+F are FRIDAY's, not emacs bindings or browser history). Keys browsers never hand to a page (Ctrl+W/T/N, Ctrl+Tab, ⌘H, ⌘Q) are avoided; ⌘⇧R is also a browser hard-reload, which FRIDAY prevents while it is open, and ⌘P is offered as an alias.
- **Dock layout** (`features/friday/layout/`). `dock-store` (persisted as `stark.friday.layout`) maps each movable panel (`side`, `terminal`) to a zone — `left`, `right` or `bottom`; there is deliberately no top zone. Two panels in one zone share it with a split fraction. Panels move by dragging their header onto drop targets or through a Move menu. The terminal's DOM host is kept in a module-level registry and re-parented when a panel moves, so xterm is never re-created.
- **Terminal — server** (`services/terminal.service.ts`, `terminal/terminal-socket.ts`, `routes/terminal.routes.ts`). Shells are node-pty processes (an optional dependency, loaded lazily; the loader restores `spawn-helper`'s exec bit because npm skips install scripts). The working directory comes from the repository registry (`gitService.context`), never from the client. The environment drops `JARVIS_*`, `npm_*` and `NODE_OPTIONS`. Sessions outlive their socket: output is kept in a 200 000-character replay buffer with the size it was written at, a detached shell is reaped after an hour, at most 8 run at once, and all are killed on shutdown. The foreground process is polled every 400 ms to report busy / done (with duration). I/O goes over a WebSocket at `/api/terminal/sessions/:id/socket`; upgrades bypass Express, so the handler re-checks the Host header, requires an allowed Origin, and checks the session cookie when sign-in is on.
- **Terminal — exposure.** `JARVIS_TERMINAL=auto` (default) enables it only when JARVIS is not exposed (loopback host, no public origin). On an exposed server it is off unless `JARVIS_TERMINAL=on`, which still requires sign-in. A terminal is full shell access as the server's user.
- **Terminal — web** (`features/friday/terminal/`). xterm 6 with fit, search, web-links and unicode11 add-ons, in a lazily loaded chunk. `terminal-store` keeps tabs per repository and the user's Protocols; `terminal-runtime` owns the xterm instances, reconnects with back-off, replays at the recorded size then refits, reads colours from the theme's CSS tokens, and adds a link provider that resolves paths in output against the repository's file list. `terminal-io` lets other code (editor run-selection, explorer drag) type into a terminal. Inside the terminal, FRIDAY's shortcuts are limited to toggle / new terminal (plus ⌘ shortcuts on macOS) so the shell gets Ctrl keys.
- **Claude Code bridge** (`ide/claude-ide.ts`, `ide/ide-socket.ts`, `features/friday/claude/`). The protocol Claude Code's VS Code extension speaks: a WebSocket MCP server on a random 127.0.0.1 port, announced by `~/.claude/ide/<port>.lock` (`$CLAUDE_CONFIG_DIR` if set; mode 0600, random 128-bit token checked in constant time from `x-claude-code-ide-authorization`). New shells get `CLAUDE_CODE_SSE_PORT`, `ENABLE_IDE_INTEGRATION` and `FORCE_CODE_TERMINAL`, so `claude` connects by itself. Tools: openFile, openDiff, getCurrentSelection, getLatestSelection, getOpenEditors, getWorkspaceFolders, getDiagnostics (empty), checkDocumentDirty, saveDocument, close_tab, closeAllDiffTabs; notifications `selection_changed` and `at_mentioned`. The editor state lives in the browser, so FRIDAY keeps a second socket (`/api/ide/socket`, same Host/Origin/session checks as the terminal) that reports open tabs and the selection (relative paths; the server maps them through the repository registry) and carries out open / save / review. `openDiff` is answered only when the user accepts (`FILE_SAVED` + contents — Claude writes the file) or rejects (`DIFF_REJECTED`); the diff shown is computed by `git diff --no-index`. The lock file is removed on exit, and stale STARK locks (dead pid) are cleared at start. It runs only when the terminal is on.
- **GitHub Copilot** (`copilot/`, `features/friday/copilot/`). GitHub's `@github/copilot-language-server` (pinned, `COPILOT_SERVER_VERSION`) is installed on request into `<data dir>/copilot` with `npm install --omit=optional --ignore-scripts` (≈90 MB instead of ≈570 MB with the native binaries), and run with the server's Node over stdio LSP (`copilot/lsp-client.ts`). Sign-in is GitHub's device flow (`signIn` → code shown in the browser → `signInConfirm`); tokens are kept by Copilot in `~/.config/github-copilot` of the server's user, so a sign-in made by another Copilot editor on the machine is reused and every JARVIS user shares it. The editor asks `/api/copilot/complete` (debounced, superseded requests cancelled) with the whole buffer; the server syncs documents (`didOpen` / full-text `didChange` / `didFocus`) and calls `textDocument/inlineCompletion`. Suggestions are a CodeMirror widget (`copilot-completions.ts`, loaded only when the extension is on); shown / accepted events go back to Copilot. Same exposure rule as the terminal.
- **Agent chat** (`chat/`, `features/friday/chat/`). No API key and no SDK: the server runs a coding agent CLI the user installed and signed in to. `AgentLocator` (`cli-agents.ts`) finds `claude` / `copilot` on the shell PATH or the usual install folders (`STARK_CHAT_CLAUDE_BIN` / `STARK_CHAT_COPILOT_BIN` override, used by the tests with `test/fake-agent-cli.mjs`) and asks `claude auth status --json`; only `loggedIn` and `authMethod` are kept, never the account's e-mail or organisation. The agent runs with the shell environment minus `ANTHROPIC_API_KEY`. Claude Code runs as one long-lived `claude -p --input-format stream-json --output-format stream-json --permission-mode acceptEdits` per conversation (resumed with `--resume <session>` when the model, folder or Commands setting changes); `--allowedTools Bash` only when Commands is ticked; refused calls come back in `result.permission_denials`. Copilot CLI runs once per message. The message is sent with an `<attached-context>` block: `File: <absolute path>` (with the editor text when unsaved) and `Selection from <absolute path>, lines a-b:` with the code in a fence. `ChangeTracker` snapshots the folder before each message and after each writing tool (`git add -A` into a temporary index, `write-tree`; the repository's own objects, or a shadow bare Git dir in `<data dir>/chat/<conversation>` for a plain folder; nested repositories are their own units) and diffs against the snapshot with `git diff --no-index -U0`, so each change is one hunk with a stable id. Keep applies the hunk to the baseline; Undo reverses it on disk. The list goes to the browser as a `changes` message, which also reloads clean tabs (`checkDisk`); a CodeMirror field draws each hunk with Keep / Undo when the editor text matches it. The browser talks over `/api/chat/socket` (same Host/Origin/session checks as the terminal).
- **npm for on-request installs** (`lib/npm.ts`): Copilot and the Claude agent are installed with the npm that ships with the running Node when present (the portable zip bundles it), else `npm` from the PATH.
