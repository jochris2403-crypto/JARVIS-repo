# JARVIS HTTP API

Base URL: `http://127.0.0.1:4310/api` (proxied as `/api` by the web dev server).

All request and response bodies are JSON. Schemas are defined in `packages/shared/src/schemas` and are authoritative.

## Conventions

- Every response carries an `X-Request-Id` header.
- Requests must be addressed to a loopback `Host`, and any `Origin` header must match the configured web origin; otherwise the API answers `403 FORBIDDEN`.

### Errors

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "No API route for GET /nope",
    "details": null,
    "requestId": "3f0c…"
  }
}
```

`details` and `requestId` are optional. Clients must branch on `code`.

| Code                    | HTTP | Meaning                                           |
| ----------------------- | ---- | ------------------------------------------------- |
| `BAD_REQUEST`           | 400  | Malformed request (e.g. invalid JSON)             |
| `VALIDATION_FAILED`     | 422  | Body/params failed schema validation              |
| `NOT_FOUND`             | 404  | Unknown route or resource                         |
| `CONFLICT`              | 409  | State conflict                                    |
| `FORBIDDEN`             | 403  | Rejected by the local-only guard or policy        |
| `READ_ONLY`             | 403  | Write attempted on a read-only connection         |
| `CONFIRMATION_REQUIRED` | 428  | Destructive operation needs explicit confirmation |
| `NOT_CONNECTED`         | 409  | The connection has no open session on the server  |
| `DB_CONNECTION_FAILED`  | 502  | Could not reach or authenticate with MySQL        |
| `DB_QUERY_FAILED`       | 400  | MySQL rejected the statement                      |
| `QUERY_TIMEOUT`         | 504  | Query exceeded its time limit                     |
| `QUERY_CANCELLED`       | 409  | Query was cancelled by the user                   |
| `INTERNAL_ERROR`        | 500  | Unexpected server error (details are logged only) |

`READ_ONLY` and `CONFIRMATION_REQUIRED` are reserved for upcoming phases and are not produced yet.

`VALIDATION_FAILED` carries `details.issues: [{ path, message }]` — never the rejected values. Database errors carry `details: { mysqlCode, errno }`.

## Endpoints

### `GET /health`

Liveness and version of the API process. Response `200`, `Cache-Control: no-store`:

```json
{
  "status": "ok",
  "name": "JARVIS",
  "version": "0.1.0",
  "uptimeSeconds": 42,
  "nodeVersion": "v24.22.3",
  "serverTime": "2026-11-17T00:00:00.000Z"
}
```

## Connections

A **connection profile** is a saved set of MySQL settings. The password is write-only: it is accepted on create/update/test and never returned.

```jsonc
// ConnectionProfile
{
  "id": "7b0c6a52-…",
  "name": "Local dev",
  "host": "127.0.0.1",
  "port": 3306,
  "user": "app",
  "database": "shop", // optional default database
  "ssl": { "enabled": false, "rejectUnauthorized": true, "ca": "-----BEGIN…" /* optional */ },
  "connectTimeoutMs": 10000, // 1000–120000
  "readOnly": false,
  "hasPassword": true,
  "createdAt": "…",
  "updatedAt": "…",
  "lastConnectedAt": "…" /* or null */,
  "connected": true, // the server holds an open pool
  "serverVersion": "8.0.45", // null when not connected
}
```

| Method & path                                                      | Body                                 | Response                                                | Notes                                                                                                                                                                                                                        |
| ------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /connections`                                                 | —                                    | `{ connections: Profile[] }`                            |                                                                                                                                                                                                                              |
| `POST /connections`                                                | settings + `password`                | `201` Profile                                           | `409 CONFLICT` on duplicate name (case-insensitive)                                                                                                                                                                          |
| `PUT /connections/:id`                                             | settings + optional `password`       | Profile                                                 | Omitted password keeps the stored one; `""` clears it. Closes the open session if host, port, user, database, SSL, timeout or password changed.                                                                              |
| `DELETE /connections/:id`                                          | —                                    | `{ deleted: true }`                                     | Closes the session first. Changes nothing on the MySQL server.                                                                                                                                                               |
| `POST /connections/test`                                           | settings + optional `password`, `id` | `{ ok, serverVersion, authenticatedAs, latencyMs }`     | Does not save. With `id` and no password, the stored password is used. `502 DB_CONNECTION_FAILED` with an actionable message on failure.                                                                                     |
| `POST /connections/:id/connect`                                    | —                                    | Profile (`connected: true`)                             | Opens a verified pool, replacing any existing one.                                                                                                                                                                           |
| `POST /connections/:id/disconnect`                                 | —                                    | Profile (`connected: false`)                            | Idempotent.                                                                                                                                                                                                                  |
| `GET /connections/:id/databases`                                   | —                                    | `{ databases: [{ name, charset, collation, system }] }` | `409 NOT_CONNECTED` if not open.                                                                                                                                                                                             |
| `GET /connections/:id/databases/:database/schema`                  | —                                    | `DatabaseSchema`                                        | `404` if the database does not exist.                                                                                                                                                                                        |
| `GET /connections/:id/databases/:database/objects/:kind/:name/ddl` | —                                    | `{ kind, name, ddl }`                                   | `kind` ∈ `table`, `view`, `procedure`, `function`, `trigger`. `ddl` is the `SHOW CREATE` statement, or `null` when MySQL hides it from this account (privileges). `404` unless the object exists in the introspected schema. |
| `POST /connections/:id/databases/:database/tables/:table/count`    | —                                    | `{ table, rows, durationMs }`                           | Exact `COUNT(*)` of a table or view, under the query time limit (`504 QUERY_TIMEOUT`); cancelled if the request is aborted. `rows` is a string above 2^53.                                                                   |

"settings" = `name`, `host`, `port`, `user`, `database?`, `ssl`, `connectTimeoutMs`, `readOnly`.

### `DatabaseSchema`

```jsonc
{
  "database": "shop",
  "tables": [{
    "name": "orders", "type": "table" /* or "view" */, "engine": "InnoDB",
    "rowEstimate": 1200,   // InnoDB statistics estimate, not an exact count; null for views
    "dataBytes": 16384, "indexBytes": 16384, "collation": "…", "comment": "", "createdAt": "…",
    "columns": [{ "name", "position", "dataType", "columnType", "nullable", "defaultValue",
                  "isPrimaryKey", "autoIncrement", "generated", "extra", "comment",
                  "charMaxLength", "numericPrecision", "numericScale" }],
    "primaryKey": ["order_id", "region_code"],   // in key order
    "indexes": [{ "name", "unique", "primary", "type", "columns": [{ "name", "subPart" }] }],
    "foreignKeys": [{ "name", "columns", "referencedSchema", "referencedTable",
                      "referencedColumns", "onUpdate", "onDelete" }]
  }],
  "relationships": [{
    "id": "fk:orders:fk_order_customer", "source": "foreign-key", "constraintName": "…",
    "fromTable": "orders", "fromColumns": ["customer_id"],          // child
    "toSchema": "shop", "toTable": "customers", "toColumns": ["id"], // parent
    "cardinality": "many-to-one",   // "one-to-one" when the FK columns are unique in the child
    "onUpdate": "NO ACTION", "onDelete": "CASCADE"
  }],
  "routines": [{ "name", "type": "procedure" | "function" }],
  "triggers": [{ "name", "table", "timing", "event" }],
  "loadedAt": "…"
}
```

Relationships come only from declared `FOREIGN KEY` constraints (`source: "foreign-key"`). Nothing is inferred from column names.

## Visual queries

The visual builder never sends SQL. It sends a **QuerySpec** (schema: `packages/shared/src/schemas/query.ts`); the server validates it against the introspected schema and compiles it. Typed SQL has its own guarded endpoint, described under [Typed SQL](#typed-sql).

| Method & path                                             | Body                                                                              | Response                                                                                                                                                                                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /connections/:id/databases/:database/query/compile` | `QuerySpec`                                                                       | `{ sql, params, displaySql }` — nothing is executed                                                                                                                                                                         |
| `POST /connections/:id/databases/:database/query/execute` | `{ query: QuerySpec, executionId: uuid }`                                         | `QueryResult`                                                                                                                                                                                                               |
| `POST /query-executions/:executionId/cancel`              | —                                                                                 | `{ cancelled: boolean }` (`false` if it is not running)                                                                                                                                                                     |
| `POST /connections/:id/databases/:database/exports`       | `{ query: QuerySpec, format: "csv" \| "json", scope: "page" \| "all", fileName }` | `{ url, expiresAt }` — validates and compiles the spec; `url` is a one-time link valid for 60 s                                                                                                                             |
| `GET /exports/:token`                                     | —                                                                                 | The file, streamed. `scope: "all"` ignores LIMIT/OFFSET and writes every matching row (up to 1,000,000) in the spec's order. `409` if this connection already has an export running; `404` if the link was used or expired. |

**Exports.** Rows are streamed from a server-side prepared statement with backpressure, so memory stays flat. CSV: RFC 4180 quoting, UTF-8 with BOM, CRLF, header row; NULL is an empty unquoted field and an empty string is `""`. JSON: an array of objects; decimals and big integers stay strings. Binary values are hex; JSON columns stay JSON. If the client disconnects, the statement is killed and its connection discarded; an error after the download has started aborts it (a truncated file never looks complete). `Content-Disposition` carries an ASCII fallback name and an RFC 5987 UTF-8 name.

```jsonc
// QuerySpec
{
  "distinct": false,
  "from": { "table": "ContactDetails", "alias": "c" },
  "joins": [{ "type": "inner" | "left" | "right" | "cross", "table": "ContactPhones", "alias": "p",
              "on": [{ "left": { "table": "c", "column": "contact_id" }, "operator": "eq",
                       "right": { "table": "p", "column": "contact_id" } }] }],   // empty for cross
  "select": [                                   // empty = SELECT *
    { "kind": "column", "column": { "table": "c", "column": "first_name" }, "alias": "Name" },
    { "kind": "aggregate", "aggregate": { "fn": "COUNT", "column": null, "distinct": false }, "alias": "n" }
  ],
  "where":  { "kind": "group", "op": "and" | "or", "items": [ /* conditions and nested groups */ ] } | null,
  "groupBy": [{ "table": "c", "column": "first_name" }],
  "having": { /* same shape as where; left side may be an aggregate */ } | null,
  "orderBy": [{ "expr": { "kind": "column" | "aggregate", … }, "direction": "asc" | "desc" }],
  "limit": 100,      // 1–1000
  "offset": 0
}

// Condition
{ "kind": "condition", "left": { "kind": "column", "column": {…} }, "operator": "eq",
  "right": { "kind": "value", "value": "ACTIVE" } }          // or { "kind": "column", "column": {…} }
// in / notIn use "values": […];  between / notBetween use "range": [a, b];  isNull / isNotNull take nothing.
```

## Typed SQL

`POST /connections/:id/databases/:database/sql/execute` with body `{ sql, executionId: uuid, confirmWrite?: boolean }` runs **one** statement typed by the user (schema: `packages/shared/src/schemas/sql.ts`). Cancel it with `POST /query-executions/:executionId/cancel`.

- The statement is classified by `classifySql()` (shared with the client). Deny by default: only `SELECT` (except `INTO OUTFILE`/`DUMPFILE`), `TABLE`, `VALUES`, `SHOW`, `DESC`/`DESCRIBE`, and `WITH`/`EXPLAIN` with no `INSERT`/`UPDATE`/`DELETE`/`REPLACE` count as reads. Everything else is a write.
- A write without `confirmWrite: true` → `428 CONFIRMATION_REQUIRED`, `details: { statement, warnings }` (e.g. "no WHERE clause"). On a read-only connection any write → `403 READ_ONLY`, confirmed or not.
- `400 BAD_REQUEST` for several statements separated by `;` (a trailing `;` is fine; `CREATE` routine/trigger bodies are allowed), transaction control (`BEGIN`, `COMMIT`, `LOCK TABLES`…), session `SET`, `USE` and `DELIMITER`.
- MySQL errors → `400 DB_QUERY_FAILED` with `details.mysqlCode`; time limit and cancellation as for visual queries.

```jsonc
// SqlResult: a statement that returned rows
{ "kind": "rows", "statement": "SELECT", "columns": [/* as QueryResult */], "rows": [[1, "Asha"]],
  "rowCount": 1, "truncated": false /* true: more than 1,000 rows, the rest were not read */,
  "resultSets": 1, "durationMs": 3 }
// …or one that changed something / returned none
{ "kind": "ok", "statement": "UPDATE", "affectedRows": 3, "changedRows": 2 /* UPDATE only, else null */,
  "insertId": null, "warningCount": 0, "info": "Rows matched: 3  Changed: 2  Warnings: 0",
  "schemaChanged": false /* true after DDL or CALL: reload the schema */, "durationMs": 5 }
```

Operators: `eq neq gt gte lt lte like notLike regexp contains notContains startsWith endsWith in notIn between notBetween isNull isNotNull`.

`contains`, `notContains`, `startsWith` and `endsWith` match the value **literally**: the server escapes `%`, `_` and its escape character and emits `LIKE ? ESCAPE '!'`, which behaves the same under every SQL mode (including `NO_BACKSLASH_ESCAPES`). `like` / `notLike` take a raw LIKE pattern.
Aggregates: `COUNT SUM AVG MIN MAX GROUP_CONCAT STDDEV_POP STDDEV_SAMP VAR_POP VAR_SAMP BIT_AND BIT_OR BIT_XOR` (`distinct` where MySQL allows it; `separator` for `GROUP_CONCAT`).

```jsonc
// QueryResult
{
  "sql": "SELECT … WHERE `c`.`status` = ?", // exactly what was sent
  "displaySql": "SELECT … WHERE `c`.`status` = 'ACTIVE'", // for reading; never executed
  "columns": [
    {
      "name": "Name",
      "table": "c" /* alias, or null if computed */,
      "dataType": "varchar",
      "numeric": false,
    },
  ],
  "rows": [["Asha"], [null]], // arrays, so duplicate column names are preserved
  "rowCount": 2,
  "durationMs": 3,
  "limit": 100,
  "offset": 0,
}
```

Cell values: numbers are numbers when exactly representable; `DECIMAL`, out-of-range `BIGINT`, dates and times are strings; JSON columns are JSON text; binary data is `{ "binary": "<hex of first 24 bytes>", "bytes": <length> }`.

Errors: `422 VALIDATION_FAILED` (unknown table/column, malformed spec), `400 DB_QUERY_FAILED` (MySQL rejected it; `details.mysqlCode`), `504 QUERY_TIMEOUT`, `409 QUERY_CANCELLED`, `409 NOT_CONNECTED`. A request aborted by the client cancels its query.

## Advanced visual queries

The QuerySpec (`packages/shared/src/schemas/query.ts`, function lists in `query-functions.ts`) gained optional parts; existing specs are unchanged.

- **Computed SELECT items** (alias required): expression trees of columns, literals and whitelisted functions (string, numeric, date, `CAST`), arithmetic, `CASE WHEN … THEN … ELSE … END`, window functions (`ROW_NUMBER RANK DENSE_RANK LAG LEAD` and aggregates `OVER (PARTITION BY … ORDER BY …)`), and JSON extraction (`$.a.b[0]` paths, validated).
- **Operands:** an expression, and an output-column name (ORDER BY only).
- **Conditions:** `subquery` for `IN`/`NOT IN`; `exists` (with `not`) and `jsonContains` condition kinds. Subqueries are nested specs, optionally correlated by equality column pairs.
- **Top level:** `with` (non-recursive CTEs, usable as table sources) and `union` (`UNION` / `UNION ALL`, column counts validated).
- Function names, CAST types, window functions, JSON paths and `DATE_FORMAT` formats come only from fixed lists; values, paths and formats are bound parameters. Window functions and CTEs are refused with an explanation on servers older than MySQL 8.0 / MariaDB 10.2 (the connection's `serverVersion`). Bound values are passed in SQL-text order.

## Record changes (Data Explorer editing)

Schema: `packages/shared/src/schemas/row-changes.ts`. Rows are identified by `rowIdentity(table)`: the primary key, else a NOT NULL unique key.

`POST /connections/:id/databases/:database/tables/:table/changes/preview` with `{ changes }` (at most 500 changes, 1,000 keys each):

```jsonc
// a change
{ "kind": "insert", "id": "c1", "values": { "name": "Ada", "country": null } }
{ "kind": "update", "id": "c2", "keys": [{ "id": 1 }], "values": { "name": "Ada Lovelace" } }
{ "kind": "delete", "id": "c3", "keys": [{ "id": 2 }, { "id": 3 }] }
// a value: string | number | boolean | null | { "hex": "0aff" } | { "default": true }

// response
{ "table": "customers", "durationMs": 4, "warnings": [],
  "statements": [{ "changeId": "c2", "kind": "update", "sql": "UPDATE … WHERE `id` = ?", "displaySql": "UPDATE … WHERE `id` = 1",
                   "requestedRows": 1, "matchedRows": 1, "cascades": [], "warnings": [] }] }
```

Warnings cover rows that vanished or match only partly, duplicate keys on insert, ON DELETE CASCADE / SET NULL / RESTRICT child counts (one level, same database), NOT NULL columns without a default, non-transactional engines and triggers.

`POST …/changes/apply` with `{ changes, expected: number[] /* the preview's counts */, confirm: true, executionId }` → `{ results: [{ changeId, kind, affectedRows, changedRows, insertId }], durationMs }`. All changes run in one transaction; each change's rows are re-counted `FOR UPDATE` first. Errors: `428 CONFIRMATION_REQUIRED`, `403 READ_ONLY` (both endpoints), `400` for views and tables without a usable key, `409 CONFLICT { changeId, changeIndex, expected, actual }` when counts changed, `400 DB_QUERY_FAILED` naming the change (duplicate key, foreign key 1451/1452, too long…). Every failure rolls back. Aborting the request kills the statement and rolls back.

## Table structure

Schema: `packages/shared/src/schemas/structure.ts`.

- `POST /connections/:id/databases/:database/structure/preview` with `{ change }` → `{ statements: string[], risk: "safe" | "caution" | "destructive", explanations: string[], table: string | null }` (`table` is the name after the change; null for a drop).
- `POST …/structure/apply` with `{ change, confirm: true, expectedStatements?: string[] }` → `{ statements, table, warningCount, durationMs }`. The server regenerates the SQL from the current schema; if it differs from `expectedStatements` it answers `409` with the new SQL in `details.statements`.

`change.kind`: `createTable renameTable dropTable addColumn modifyColumn renameColumn dropColumn setPrimaryKey dropPrimaryKey addIndex dropIndex addForeignKey dropForeignKey dropCheck`. Column types are validated against a whitelist grammar (ENUM/SET values escaped); defaults are escaped literals or a small set of expressions (`CURRENT_TIMESTAMP`, …).

Errors: `422` invalid change, `404` unknown table/column/index, `409` name clash or stale preview, `428` not confirmed, `403 READ_ONLY`, `400 DB_QUERY_FAILED`. The server schema cache is cleared after every apply, successful or not.

## Database management

Schema: `packages/shared/src/schemas/manage.ts`.

- `GET /connections/:id/manage/databases` → `{ databases: ManagedDatabase[] }` (table/view/routine/trigger counts, size, charset, collation).
- `GET /connections/:id/manage/charsets` → available character sets and collations.
- `POST /connections/:id/manage/preview` with `{ operation }` → `{ action, statements, risk, summary, consequences, typedConfirmation, database }`.
- `POST /connections/:id/manage/apply` with `{ operation, confirm: true, confirmText? }` → `{ action, statements, database, name, warningCount, durationMs }`. `confirmText` must equal the name when `typedConfirmation` is set.

`operation.action`: `createDatabase dropDatabase truncateTable copyTable createView renameView dropView createRoutine dropRoutine createTrigger dropTrigger`. System databases and the connection's own default database cannot be dropped. A view body must be exactly one read-only SELECT.

Errors: `403 READ_ONLY` / `FORBIDDEN`, `428 CONFIRMATION_REQUIRED`, `409 CONFLICT`, `404`, `422`, `400 DB_QUERY_FAILED` with `details.errno` and `details.requiredPrivilege` when MySQL names a missing privilege.

## Database overview

`GET /connections/:id/databases/:database/overview` → server version and uptime, database size (data vs index), largest tables, row estimates, tables without a primary key, foreign-key counts, engines and collations in use, object counts and readable `SHOW GLOBAL STATUS` values. Each section is read separately; sections the account may not read are listed in `unavailable` instead of failing the request.

## Query history and saved queries

Stored in the JARVIS data directory (`query-history.jsonl`, `saved-queries.json`), not in MySQL. Never contain passwords (masked before storage) or result rows.

- `GET /history?connectionId&database&status&mode&search&limit`, `POST /history` (one finished, failed or cancelled run: connection, database, mode, SQL, builder state for visual runs, duration, row count or error), `DELETE /history[?connectionId]`, `DELETE /history/:entryId`. Capped at 500 entries per connection.
- `GET /saved-queries` (folders and queries), `POST /saved-queries`, `PATCH /saved-queries/:queryId` (rename, describe, move, update), `POST /saved-queries/:queryId/duplicate`, `DELETE /saved-queries/:queryId`.
- `POST /saved-query-folders`, `PATCH /saved-query-folders/:folderId`, `DELETE /saved-query-folders/:folderId` (its queries move out, they are not deleted).

Visual queries store the builder state as `{ version, state }` beside the SQL text.

## Git (E.D.I.T.H.)

All under `/api/git`. Repository routes are `/repos/:repoId/...` and accept `?worktree=<path>` to act on a linked worktree. Bodies and responses are the `git*` schemas in `packages/shared/src/schemas/git.ts`. Failures use `GIT_FAILED` (400, git's message) and `GIT_UNAVAILABLE` (503, git not installed).

| Method           | Path                                                                                             | Purpose                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| GET              | `/info`                                                                                          | git version and global identity                                                    |
| GET, POST        | `/repos`                                                                                         | list / add a local repository                                                      |
| POST             | `/repos/clone`                                                                                   | clone a URL (returns a job)                                                        |
| PATCH, DELETE    | `/repos/:repoId`                                                                                 | rename / forget (files are left alone)                                             |
| GET              | `/jobs/:jobId`, POST `/jobs/:jobId/cancel`                                                       | progress of clone/fetch/pull/push                                                  |
| GET              | `/status`                                                                                        | porcelain v2 status (untracked files listed one by one) plus operation in progress |
| POST             | `/stage`, `/unstage`, `/discard`, `/apply-patch`                                                 | index and working-tree changes (whole files, hunks, lines)                         |
| GET              | `/diff`, `/file`; PUT `/file`                                                                    | diffs and file contents (see below)                                                |
| POST             | `/commit`; GET/PUT `/identity`                                                                   | commit (amend, sign-off, no-verify); repository identity                           |
| GET              | `/log`, `/commits/:rev`                                                                          | history pages and commit details                                                   |
| GET              | `/refs`                                                                                          | branches, remote branches, tags                                                    |
| POST             | `/branches`, `/branches/rename`, `/branches/delete`, `/branches/upstream`, `/checkout`, `/merge` | branches                                                                           |
| POST             | `/tags`, `/tags/delete`, `/tags/push`                                                            | tags                                                                               |
| GET, POST, PATCH | `/remotes`; POST `/remotes/delete`                                                               | remotes                                                                            |
| POST             | `/fetch`, `/pull`, `/push`                                                                       | network operations (jobs)                                                          |
| GET, POST        | `/worktrees`; POST `/worktrees/remove`, `/worktrees/lock`, `/worktrees/prune`                    | worktrees                                                                          |
| GET, POST        | `/stashes`; POST `/stashes/apply`, `/stashes/drop`, `/stashes/clear`, `/stashes/branch`          | stash                                                                              |
| POST             | `/cherry-pick`, `/revert`, `/reset`, `/rebase`, `/rebase/interactive`                            | rewriting history; may stop for conflicts                                          |
| POST             | `/operation`                                                                                     | continue / skip / abort the operation in progress                                  |
| GET              | `/conflict`; POST `/resolve`                                                                     | conflict versions (base, ours, theirs, working) and resolution                     |

### Files and search (F.R.I.D.A.Y.)

| Method | Path                                              | Purpose                                                                                                                                                                                                           |
| ------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/file?path=`                                     | `{ content, binary, utf8, size, hash }` — `hash` is the SHA-1 of the bytes, `null` when the file is missing                                                                                                       |
| PUT    | `/file`                                           | body `{ path, content, expectedHash? }` → `{ hash, size, status }`; 409 `CONFLICT` if the file changed on disk (`expectedHash: null` means "must not exist")                                                      |
| GET    | `/files`                                          | `{ files, truncated }` — tracked and untracked, ignored files excluded (50 000 max)                                                                                                                               |
| POST   | `/files/rename`                                   | body `{ from, to }`; refuses to overwrite                                                                                                                                                                         |
| POST   | `/files/delete`                                   | body `{ path }`; files only                                                                                                                                                                                       |
| GET    | `/search?q=&regex=&case=&word=&include=&context=` | `{ matches: [{ path, line, column, text, before, after }], fileCount, truncated }` — flags are `0`/`1`; `include` is comma-separated globs; `context` (`0`–`3`) fills `before`/`after` with the surrounding lines |

Paths are relative to the repository (or worktree) root; `..`, absolute paths, `.git` and symbolic links that lead outside the root are refused.

### Claude Code link (F.R.I.D.A.Y.)

`GET /api/ide` → `{ available, reason?, port, clients, claudeCommand }` — the bridge's port, how many Claude Code sessions are connected, and how to start `claude` (null when not installed). Present when the terminal is.

**Socket** `GET /api/ide/socket` (WebSocket; same checks as the terminal socket). JSON messages:

- browser → server: `{ t: 'state', target, editors: [{ path, active, dirty, preview, languageId, lineCount }], selection: { path, text, start, end } | null }`, `{ t: 'reply', id, ok, message? }`, `{ t: 'decide', id, accept }`, `{ t: 'mention', path, lineStart?, lineEnd? }` (0-based lines)
- server → browser: `{ t: 'clients', count, port }`, `{ t: 'call', id, command: { kind: 'open', target, path, line?, endLine?, startText?, endText?, preview, focus } | { kind: 'save', target, path } }`, `{ t: 'diff', id, title, target, path, isNew, file, contents }`, `{ t: 'diffClosed', id }`

Claude Code itself connects to the bridge's own loopback port (announced in `~/.claude/ide/<port>.lock`), not to the API.

### GitHub Copilot (F.R.I.D.A.Y.)

| Method | Path                | Description                                                                                                                                                                                              |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/copilot`          | `{ available, reason?, installed, installing, installError, version, running, auth, user, signIn: { userCode, verificationUri } \| null, message }`; `?check=1` asks Copilot for the sign-in state first |
| POST   | `/copilot/install`  | downloads the pinned language server → `202` status                                                                                                                                                      |
| POST   | `/copilot/sign-in`  | starts GitHub's device sign-in; the code is in `signIn` until it completes                                                                                                                               |
| POST   | `/copilot/sign-out` | signs Copilot out                                                                                                                                                                                        |
| POST   | `/copilot/complete` | body `{ repoId, worktree?, path, text, version, position: { line, character }, tabSize?, insertSpaces?, invoked? }` → `{ items: [{ insertText, range, uuid }] }` (empty when not signed in)              |
| POST   | `/copilot/event`    | body `{ uuid, event: 'shown' \| 'accepted' }` → `204`                                                                                                                                                    |

### Claude chat (F.R.I.D.A.Y.)

`/api/chat`. Present when the terminal is on (same exposure rule); otherwise `available` is `false` and the other routes answer `FORBIDDEN`.

| Method | Path            | Description                                                                                                                                                                             |
| ------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/chat`         | `{ available, reason?, installed, installing, installError, version, account: { connected, source: 'saved' \| 'env' \| null, hint } }` (`hint` is `…` plus the key's last 4 characters) |
| POST   | `/chat/install` | downloads the pinned Claude Agent SDK → `202` status                                                                                                                                    |
| PUT    | `/chat/account` | body `{ apiKey }` (`sk-ant-…`): checked with Anthropic (`400` if refused), then stored encrypted → status                                                                               |
| DELETE | `/chat/account` | forgets the stored key (and ends open conversations) → status                                                                                                                           |

Conversations run over the WebSocket `/api/chat/socket` (same Host / Origin / session checks as the terminal):

- browser → server: `{ t: 'attach', conversation }`, `{ t: 'send', conversation, target: { repoId, worktree }, model, text }`, `{ t: 'permission', conversation, id, allow, always? }`, `{ t: 'stop', conversation }`, `{ t: 'close', conversation }` (`conversation` is a UUID the browser picks)
- server → browser: `{ t: 'history', conversation, events, busy }` (on attach), `{ t: 'event', conversation, event }`, `{ t: 'busy', conversation, busy }`; events are `user`, `ready { model, cwd }`, `text { id, delta }`, `tool { id, name, input }`, `toolResult { id, ok, output }`, `permission { id, tool, title, input, diff?, canAlways }`, `permissionDone { id, allowed }`, `done { costUsd, error }`, `error { message }`

### Terminal (F.R.I.D.A.Y.)

`/api/terminal`. Available when `JARVIS_TERMINAL` allows it (see DEPLOYMENT.md); otherwise `available` is `false` with a `reason`, and creating a session is refused with `FORBIDDEN`.

| Method | Path            | Description                                                                                                               |
| ------ | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/`             | `{ available, reason?, shell?, maxSessions, sessions: [{ id, repoId, cwd, shell, process, busy, createdAt, exitCode }] }` |
| POST   | `/sessions`     | body `{ repoId, worktree?, cols, rows }` → `201` session; the shell starts in the repository's folder                     |
| DELETE | `/sessions/:id` | kills the shell → `204`                                                                                                   |

**Socket** `GET /api/terminal/sessions/:id/socket` (WebSocket upgrade). Requires an allowed `Origin`, and the session cookie when sign-in is on. Messages are JSON:

- client → server: `{ t: 'in', d }` (keystrokes), `{ t: 'resize', cols, rows }`
- server → client: `{ t: 'replay', d, cols, rows }` (buffered output, sent first), `{ t: 'out', d }`, `{ t: 'state', process, busy }`, `{ t: 'done', process, ms }` (a command finished), `{ t: 'exit', code }`
