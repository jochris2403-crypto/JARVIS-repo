# S.T.A.R.K. HTTP API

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

A **connection profile** is a saved set of database settings for one engine: `mysql`, `postgres` or `cassandra`. The password is write-only: it is accepted on create/update/test and never returned.

```jsonc
// ConnectionProfile
{
  "id": "7b0c6a52-…",
  "name": "Local dev",
  "engine": "mysql", // mysql | postgres | cassandra (fixed once created)
  "host": "127.0.0.1",
  "port": 3306,
  "user": "app",
  "database": "shop", // optional default database (PostgreSQL: the database to open; Cassandra: default keyspace)
  "localDataCenter": "datacenter1", // Cassandra only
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

"settings" = `name`, `engine` (default `mysql`), `host` (Cassandra: comma-separated contact points), `port`, `user`, `database?`, `localDataCenter?` (Cassandra), `ssl`, `connectTimeoutMs`, `readOnly`.

**Engines.** For PostgreSQL, the `:database` path segment is a **schema** of the connected database; for Cassandra it is a **keyspace**. Endpoints that only exist for MySQL (table structure; database management on PostgreSQL; record changes and exports on Cassandra) answer `400 BAD_REQUEST` "… is available for MySQL connections only" on other engines. Record changes and exports work on PostgreSQL (see below). Cassandra has its own database management actions (see Database management). Visual queries (`query/compile`, `query/execute`) on PostgreSQL accept the full `QuerySpec` and compile to PostgreSQL (double-quoted names, `$1…$n` parameters; `displaySql` writes every value as a quoted literal). What PostgreSQL cannot express — `cast` to `unsigned`, DATE_FORMAT formats with `%U %u %V %X %w`, `BIT_XOR` before PostgreSQL 14 — answers `400 BAD_REQUEST` with the reason; mistakes in the spec are `422` as on MySQL. On Cassandra the Data Explorer uses:

| Method & path                                                | Body                                                                        | Response                                        | Notes                                                                                                                                                                                         |
| ------------------------------------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /connections/:id/databases/:keyspace/cassandra/browse` | `{ table, pageSize (1–1000), pageState?, partitionKey?: { column: text } }` | `{ columns, rows, pageState, cql, durationMs }` | Reads forward; pass the returned `pageState` for the next page (`null` at the end). With `partitionKey`, every partition-key column must be given and only that partition is read. Read-only. |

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

| Method & path                                             | Body                                                                                       | Response                                                                                                                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /connections/:id/databases/:database/query/compile` | `QuerySpec`                                                                                | `{ sql, params, displaySql }` — nothing is executed                                                                                                                                                                         |
| `POST /connections/:id/databases/:database/query/execute` | `{ query: QuerySpec, executionId: uuid }`                                                  | `QueryResult`                                                                                                                                                                                                               |
| `POST /query-executions/:executionId/cancel`              | —                                                                                          | `{ cancelled: boolean }` (`false` if it is not running)                                                                                                                                                                     |
| `POST /connections/:id/databases/:database/exports`       | `{ query: QuerySpec, format: "csv" \| "json" \| "sql", scope: "page" \| "all", fileName }` | `{ url, expiresAt }` — validates and compiles the spec; `url` is a one-time link valid for 60 s                                                                                                                             |
| `GET /exports/:token`                                     | —                                                                                          | The file, streamed. `scope: "all"` ignores LIMIT/OFFSET and writes every matching row (up to 1,000,000) in the spec's order. `409` if this connection already has an export running; `404` if the link was used or expired. |

**Exports.** Rows are streamed from a server-side prepared statement with backpressure, so memory stays flat. CSV: RFC 4180 quoting, UTF-8 with BOM, CRLF, header row; NULL is an empty unquoted field and an empty string is `""`. JSON: an array of objects; decimals and big integers stay strings. Binary values are hex; JSON columns stay JSON. If the client disconnects, the statement is killed and its connection discarded; an error after the download has started aborts it (a truncated file never looks complete). `Content-Disposition` carries an ASCII fallback name and an RFC 5987 UTF-8 name. On PostgreSQL rows are read through a server-side cursor in a read-only transaction, 500 per FETCH as the response drains; json/jsonb columns are written as JSON values in JSON exports. `format: "sql"` (PostgreSQL only; `400` on MySQL) writes `BEGIN;`, one `INSERT INTO "schema"."table" (…) VALUES (…);` per row and `COMMIT;` (`application/sql`): literals are quoted with doubled quotes, text with a backslash as `E'…'`, bytea as `'\x…'::bytea`; generated columns are left out and an included GENERATED ALWAYS identity column adds `OVERRIDING SYSTEM VALUE`. It needs plain columns of one table (no joins, grouping or combined queries; not a view), else `400`.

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

`POST /connections/:id/databases/:database/sql/execute` with body `{ sql, executionId: uuid, confirmWrite?: boolean }` runs **one** statement typed by the user (SQL on MySQL and PostgreSQL, CQL on Cassandra) (schema: `packages/shared/src/schemas/sql.ts`). Cancel it with `POST /query-executions/:executionId/cancel`.

- The statement is classified by `classifySql()` (shared with the client). Deny by default: only `SELECT` (except `INTO OUTFILE`/`DUMPFILE`), `TABLE`, `VALUES`, `SHOW`, `DESC`/`DESCRIBE`, and `WITH`/`EXPLAIN` with no `INSERT`/`UPDATE`/`DELETE`/`REPLACE` count as reads. Everything else is a write.
- A write without `confirmWrite: true` → `428 CONFIRMATION_REQUIRED`, `details: { statement, warnings }` (e.g. "no WHERE clause"). On a read-only connection any write → `403 READ_ONLY`, confirmed or not.
- `400 BAD_REQUEST` for several statements separated by `;` (a trailing `;` is fine; `CREATE` routine/trigger bodies are allowed), transaction control (`BEGIN`, `COMMIT`, `LOCK TABLES`…), session `SET`, `USE` and `DELIMITER`.
- PostgreSQL: each statement runs in its own transaction with the schema as `search_path`; `SET`/`RESET` are refused, `DO`/`COPY`/`VACUUM`/`ANALYZE` count as writes, `CREATE FUNCTION` / `DO` bodies may contain `;`. Cancel calls `pg_cancel_backend`.
- Cassandra: `SELECT`, `DESCRIBE`/`DESC` and `LIST` are reads; `BEGIN BATCH … APPLY BATCH` is one write statement; `USE` is refused (the keyspace comes from the path). Cancel stops waiting for the reply; the server may still apply the statement.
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

**PostgreSQL.** The same contract: `sql` has `$1…$n` placeholders, `displaySql` PostgreSQL literals, names are `"`-quoted and the table is schema-qualified. The transaction sets `search_path`, `statement_timeout` and `lock_timeout` with `SET LOCAL`. PostgreSQL has no LIMIT on UPDATE/DELETE, so after each write its row count must equal the confirmed count, else `409 CONFLICT` and rollback. An insert with nothing given is `INSERT … DEFAULT VALUES`; a table with one serial/identity column gets `RETURNING` it, reported as `insertId`; `changedRows` is always null. Values are untyped parameters read as the column's type (numeric, json/jsonb, `{a,b}` array literals, timestamps with or without zone, uuid, enums); booleans are true/false (`1`/`0` accepted for boolean columns); `{ hex }` only for bytea. Generated columns, and GENERATED ALWAYS identity columns given anything but DEFAULT, are refused with `400`. Errors carry `details.sqlState` (e.g. `23505`); a lock wait past the time limit is `504 QUERY_TIMEOUT`; cancelling uses `pg_cancel_backend`.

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

**Cassandra.** Schema: `packages/shared/src/schemas/cassandra-manage.ts`. Preview and apply take the same request and return the same shapes; each action belongs to one engine, and an action of the other engine answers `400 BAD_REQUEST`.

- `GET /connections/:id/manage/keyspaces` → `{ keyspaces: ManagedKeyspace[] (replication, durableWrites, system, table/view/type/function/aggregate counts), cluster: { releaseVersion, dataCenters: [{ name, nodes }], materializedViewsEnabled, userDefinedFunctionsEnabled, saiAvailable } }`.
- `GET /connections/:id/manage/keyspaces/:keyspace/objects` → `{ keyspace, system, tables (columns with kind partition_key / clustering / static / regular, position, order; defaultTimeToLive, gcGraceSeconds, compaction, compression), views, indexes, types, functions, aggregates }`.

Cassandra `operation.action`: `createKeyspace alterKeyspace dropKeyspace` (replication `{ strategy: 'SimpleStrategy', replicationFactor }` or `{ strategy: 'NetworkTopologyStrategy', dataCenters: { dc: rf } }`, `durableWrites`, `ifNotExists`); `createCqlTable addCqlColumns dropCqlColumns renameCqlColumn alterCqlTableOptions dropCqlTable truncateCqlTable`; `createIndex dropIndex` (`target`: `value values keys entries full`, `using`: `legacy sai`); `createMaterializedView dropMaterializedView`; `createType alterType dropType`; `dropFunction dropAggregate` (`argumentTypes` picks an overload). Types are sent as CQL text (`map<text, frozen<list<int>>>`) and re-emitted by the server from its parse; names are `[A-Za-z0-9_]{1,48}`, matched case-sensitively and always quoted. Typed confirmation: `dropKeyspace`, `dropCqlTable`, `truncateCqlTable`. System keyspaces are refused (`403`). Unknown data centres, impossible keys (non-frozen collections, counters mixed with other columns, static columns without clustering, renaming a non-key column, view keys that miss a base key column or add more than one) are `422`; names in use, a type still used, or dropping columns of a table with views are `409`. When the server has materialized views disabled, apply answers `400 DB_QUERY_FAILED` naming `materialized_views_enabled`. The Table Structure endpoints (`…/structure/preview|apply`) refuse Cassandra connections with `400` pointing here.

## Database overview

`GET /connections/:id/databases/:database/overview` → server version and uptime, database size (data vs index), largest tables, row estimates, tables without a primary key, foreign-key counts, engines and collations in use, object counts and readable `SHOW GLOBAL STATUS` values. Each section is read separately; sections the account may not read are listed in `unavailable` instead of failing the request.

## Query history and saved queries

Stored in the JARVIS data directory (`query-history.jsonl`, `saved-queries.json`), not in MySQL. Never contain passwords (masked before storage) or result rows.

- `GET /history?connectionId&database&status&mode&search&limit`, `POST /history` (one finished, failed or cancelled run: connection, database, mode, SQL, builder state for visual runs, duration, row count or error), `DELETE /history[?connectionId]`, `DELETE /history/:entryId`. Capped at 500 entries per connection.
- History entries and saved queries carry `engine` (`mysql` | `postgres` | `cassandra`), stamped by the server from the connection when recorded or saved (clients cannot send it; older entries have none). The web app refuses to reopen a query on a connection whose engine has changed since.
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

| Method | Path                                                                          | Purpose                                                                                                                                                                                                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/file?path=`                                                                 | `{ content, binary, utf8, size, hash }` — `hash` is the SHA-1 of the bytes, `null` when the file is missing                                                                                                                                                                                                                                         |
| PUT    | `/file`                                                                       | body `{ path, content, expectedHash? }` → `{ hash, size, status }`; 409 `CONFLICT` if the file changed on disk (`expectedHash: null` means "must not exist")                                                                                                                                                                                        |
| GET    | `/raw?path=`                                                                  | The file's bytes with its content type (`Range` supported, 50 MB max), for the image / PDF / media / font / hex viewers; sent with `nosniff`, `inline` and a sandboxing CSP                                                                                                                                                                         |
| GET    | `/diff?source=&path=&commit=&from=&to=&mergeBase=&context=&ignoreWhitespace=` | `{ files, truncated }` — `source` is `unstaged`, `staged`, `worktree` (everything uncommitted against `HEAD`; new untracked files are not included), `commit` (with `commit`) or `range` (`from`..`to`; `mergeBase=1` compares `to` with where it split from `from`, `from...to`); `context` is 0–1 000 000 lines (a large value shows whole files) |
| GET    | `/files`                                                                      | `{ files, truncated }` — tracked and untracked, ignored files excluded (50 000 max)                                                                                                                                                                                                                                                                 |
| POST   | `/files/rename`                                                               | body `{ from, to }`; refuses to overwrite                                                                                                                                                                                                                                                                                                           |
| POST   | `/files/delete`                                                               | body `{ path }`; files only                                                                                                                                                                                                                                                                                                                         |
| GET    | `/search?q=&regex=&case=&word=&include=&context=`                             | `{ matches: [{ path, line, column, text, before, after }], fileCount, truncated }` — flags are `0`/`1`; `include` is comma-separated globs; `context` (`0`–`3`) fills `before`/`after` with the surrounding lines                                                                                                                                   |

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

### Zoho Services (F.R.I.D.A.Y.)

`/api/zoho`. Present only when the terminal is available, since the extension runs commands and tasks on the server. Otherwise `GET /` answers `available: false` with a `reason`, and every other route answers `FORBIDDEN`.

| Method | Path          | Description                                                                                                                                                                                                                                                                                                                                      |
| ------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/`           | status: `{ available, enabled, extension: { path, version, displayName, source: 'vscode' \| 'installed' \| 'custom' } \| null, host: 'stopped' \| 'starting' \| 'running' \| 'crashed', hostError?, activated, java: { available, reason?, home?, server: 'stopped' \| 'starting' \| 'importing' \| 'ready' \| 'error', message?, debugger? } }` |
| PUT    | `/setup`      | body `{ enabled?, extensionPath? }`: turns it on or off, or uses an unpacked extension folder (`null` finds it automatically) → status                                                                                                                                                                                                           |
| POST   | `/restart`    | restarts the extension host → status                                                                                                                                                                                                                                                                                                             |
| POST   | `/install`    | body: the `.vsix` file (raw bytes, up to 300 MB); unpacks it into the data folder → status                                                                                                                                                                                                                                                       |
| PUT    | `/settings`   | body `{ key, value }`: writes a user setting (`value: undefined` removes it) → `{ ok: true }`                                                                                                                                                                                                                                                    |
| GET    | `/tasks`      | the extension's registered tasks `[{ label, projectPath? }]`                                                                                                                                                                                                                                                                                     |
| POST   | `/tasks/run`  | body `{ label, projectPath? }`: runs a task in a terminal → `{ ok: true }`                                                                                                                                                                                                                                                                       |
| GET    | `/files/file` | `?path=<absolute>`: a file outside the repositories that the extension opened (a deployment's configuration or log), same shape as the repository file endpoint. Only while Zoho Services is on, only under the home folder or a project, never inside the data folder                                                                           |
| PUT    | `/files/file` | body `{ path, content, expectedHash? }`: saves it (`409` if it changed on disk since `expectedHash`)                                                                                                                                                                                                                                             |
| GET    | `/files/raw`  | `?path=`: the raw bytes, served like `/api/git/repos/:id/raw` (sandboxed, no-sniff)                                                                                                                                                                                                                                                              |

**Socket** `GET /api/zoho/socket` (WebSocket upgrade). It has the same `Origin` and sign-in rules as the terminal socket. The server first sends `{ t: 'snapshot', snapshot }`, which holds the status, menu, views, trees, open forms and prompts, output channels, progress, diagnostics, debug sessions and breakpoints. Updates follow as they happen. Messages are JSON, validated by `zohoClientMessageSchema` / `ZohoServerMessage` in `packages/shared/src/schemas/zoho.ts`:

- client → server:
  - Running things: `command`, `menuInvoke`.
  - Trees: `treeChildren` (answered with `treeChildren` carrying the same `req`), `treeInvoke`, `treeToggle`, `treeSearch`.
  - Dialogs: `formAction`, `formDismiss`, `alertAnswer`, `quickPickAnswer`, `inputBoxAnswer`.
  - `editor` (an `open`, `active` or `save` event with an absolute path).
  - `workspace` (`{ folder }`: the repository or worktree selected in FRIDAY; new projects are cloned into it).
  - Debugging: `debugRequest` (a whitelisted DAP request such as `stackTrace`, `scopes`, `variables` or `evaluate`, answered with `debugReply`), `debugAction` (`continue`, `pause`, `next`, `stepIn`, `stepOut`, `restart`, `stop` or `hotCodeReplace`) and `setBreakpoints` (`{ path, breakpoints: [{ line, enabled, condition?, hitCondition?, logMessage? }] }`, kept across restarts).
- server → client:
  - State: `status`, `menu`, `trees`, `settings`.
  - Trees: `treeChanged`, `treeExpand`, `treeChildren`.
  - Dialogs: `form`, `formClosed`, `alert`, `alertClosed`, `quickPick`, `quickPickClosed`, `inputBox`, `inputBoxClosed`.
  - Feedback: `notify`, `progress`, `progressDone`.
  - Output: `log` (lines for an output channel).
  - Effects: `openFile`, `openTerminal`, `showChannel`, `revealView`.
  - Problems: `diagnostics`.
  - Debugging: `debugSessions`, `debugOutput`, `debugReply`, `breakpoints`.

## Redis (H.O.M.E.R.)

Under `/api/homer`. Passwords are encrypted at rest and never returned (`hasPassword` instead).

| Method       | Path                                                      | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET / POST   | `/connections`                                            | List / create (`{ name, host, port, username, password?, db, tls, readOnly, connectTimeoutMs }`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST         | `/connections/test`                                       | `{ connection, id? }` → `{ ok, version, mode, latencyMs }`; with `id`, a blank password uses the saved one                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| PUT / DELETE | `/connections/:id`                                        | Update (omitted password keeps it, `''` removes it) / delete                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/connections/:id/databases`                              | `{ count, databases: [{ index, keys, expires }] }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET          | `/connections/:id/keys?db=&pattern=&cursor=&count=&type=` | SCAN page: `{ cursor, keys: [{ key, type, ttl }], total }` (`cursor` `'0'` when done)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET          | `/connections/:id/key?db=&key=&offset=&limit=`            | `{ key, type, ttl, encoding, memory, length, offset, value }`; `value` by type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST         | `/connections/:id/edit`                                   | One typed edit (`op`: create, setString, delete, rename, expire, hashSet, hashDelete, listPush, listSet, listRemove, setAdd, setRemove, zsetAdd, zsetRemove, streamAdd, streamDelete) → `{ ok, affected }`; 403 `READ_ONLY` on read-only connections. `create` takes `type` string, hash, list, set, zset, stream, json (needs RedisJSON), geo or hyperloglog, with `value`, or all at once `fields` (hash, stream), `items` (list, set, hyperloglog), `members: [{ member, score }]` (zset) or `points: [{ member, longitude, latitude }]` (geo); 409 if the key exists |
| POST         | `/connections/:id/command`                                | `{ db, command, confirmed }` → `{ status: 'ok', reply, durationMs, db }` or `{ status: 'confirm', reason }` for dangerous commands                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET          | `/connections/:id/info`                                   | Every INFO section, parsed, with the keyspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| GET          | `/connections/:id/slowlog`                                | The last 128 SLOWLOG entries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/commands`                                               | Command names, for completion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## API playground (K.A.R.E.N.)

Under `/api/karen`. Requests are sent by the server with Node's fetch; the STARK session cookie is never forwarded and only http/https URLs are allowed. Secret variables, saved requests and history are encrypted at rest.

| Method         | Path                      | Purpose                                                                                                                                                                                                                             |
| -------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST           | `/send`                   | `{ requestId, environmentId, request, record }` → `{ historyId, sentAt, resolved, response, error }`; network failures come back in `error` (`TIMEOUT`, `CANCELLED`, `DNS`, `REFUSED`, `TLS`, `INVALID_URL`…), not as an HTTP error |
| POST           | `/send/:requestId/cancel` | Cancels a running send → `{ cancelled }`                                                                                                                                                                                            |
| POST           | `/resolve`                | `{ environmentId, request, reveal }` → the request as it would be sent (secrets masked unless `reveal`), for Copy as cURL                                                                                                           |
| GET / POST     | `/environments`           | `{ globals, environments }` / create `{ name, variables }`                                                                                                                                                                          |
| PUT / DELETE   | `/environments/:id`       | Update (`globals` for the globals; a variable `value: null` keeps a stored secret) / delete                                                                                                                                         |
| GET / POST     | `/collections`            | `{ collections, requests }` / create `{ name, parentId }`                                                                                                                                                                           |
| PATCH / DELETE | `/collections/:id`        | Rename or move / delete with its folders and requests                                                                                                                                                                               |
| POST           | `/requests`               | Save `{ collectionId, name, request }`                                                                                                                                                                                              |
| PUT / DELETE   | `/requests/:id`           | Update / delete; `POST /requests/:id/duplicate` copies                                                                                                                                                                              |
| GET / DELETE   | `/history`                | The last 200 sends (summaries) / clear                                                                                                                                                                                              |
| GET / DELETE   | `/history/:id`            | One entry with its request and response / delete                                                                                                                                                                                    |
