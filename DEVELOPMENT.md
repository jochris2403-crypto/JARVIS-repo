# Development Guide

## Setup

```bash
nvm use            # or any Node ≥ 22.12
npm install
npm run dev        # API on 127.0.0.1:4310, web on localhost:5173
```

Optional: `cp .env.example .env` to override ports, data directory or log level. `.env` is git-ignored.

## Development database

Tests and local exploration use a **project-local MySQL instance** — its own data directory (`.jarvis-data/mysql`), port **3307** on loopback, and randomly generated credentials. It is independent of any MySQL server already on the machine and never reads or changes it.

```bash
npm run db:init     # one-off: create the instance, a jarvis_dev account and the jarvis_demo schema
npm run db:start    # after a reboot
npm run db:stop
npm run db:seed     # recreate jarvis_demo from scripts/dev-db-seed.sql
```

`db:init` writes the credentials to `.env.test` (git-ignored). Use those values in the New connection dialog to try JARVIS against the demo schema. Requires the `mysqld` and `mysql` binaries (e.g. `brew install mysql@8.0`). Without it, MySQL-backed tests are skipped.

## Development Redis

H.O.M.E.R.'s tests and local exploration use a **project-local Redis** (`.jarvis-data/redis`, port **6380** on loopback, random password), independent of any Redis on the machine.

```bash
npm run redis:init    # one-off: configure, start and seed demo keys in db0
npm run redis:start   # after a reboot
npm run redis:stop
npm run redis:seed    # recreate the demo keys
```

`redis:init` adds `JARVIS_TEST_REDIS_HOST/PORT/PASSWORD` to `.env.test`. Server tests use database 15 and the end-to-end test database 14 (both wiped). Requires `redis-server` (e.g. `brew install redis`); without it, the Redis-backed tests are skipped.

## Development PostgreSQL and Cassandra

V.E.R.O.N.I.C.A.'s PostgreSQL and Cassandra support is tested against **project-local instances**, independent of any already on the machine:

- PostgreSQL: `.jarvis-data/postgres`, port **5433** on loopback, a `stark` superuser with a random password, database `stark_demo` with the `public` and `shop` schemas. Needs PostgreSQL 13+ (e.g. `brew install postgresql@17`; set `PG_BIN` for another location).
- Cassandra: `.jarvis-data/cassandra`, loopback only, CQL port **9043** (storage 7010, JMX 7299), password authentication with a `stark` superuser, data centre `datacenter1`, keyspace `stark_demo`. Needs Cassandra 4+ (e.g. `brew install cassandra`) and a JDK it supports.

```bash
npm run pg:init          # one-off: create, start and seed
npm run pg:start         # after a reboot
npm run pg:stop
npm run pg:seed          # recreate stark_demo
npm run cassandra:init   # one-off: configure, start (≈30 s) and seed
npm run cassandra:start
npm run cassandra:stop
npm run cassandra:seed
```

The init scripts add `JARVIS_TEST_PG_*` and `JARVIS_TEST_CASSANDRA_*` (host, port, user, password; database / data centre) to `.env.test`. The server's engine tests (`routes/engines.routes.test.ts`) use them and write only to scratch `stark_test_*` schemas and keyspaces, which they drop; without the variables they are skipped.

## Daily workflow

1. Make a change.
2. `npm run verify` — typecheck, lint, format check and all unit/integration tests. This must pass before a phase is considered done.
3. `npm run test:e2e` for anything touching user flows. First run only: `npx playwright install chromium`.
4. Update [TASKS.md](./TASKS.md) and [docs/PROGRESS.md](./docs/PROGRESS.md) when meaningful work lands.

Per-workspace commands: `npm run <script> -w @jarvis/web` (or `@jarvis/server`, `@jarvis/shared`).

## Conventions

- **Spec first.** `PROMPT.md` is the source of truth. If a requirement cannot be met, record the limitation in TASKS.md — never fake it in the UI.
- **No placeholder controls.** A button that is rendered must work. Unavailable features use `EmptyState`.
- **No mock data in production code.** Test fixtures live in test files.
- **Contracts in `packages/shared`.** Add a Zod schema there, infer the type, validate on both sides.
- **Server layering:** route → controller → service. Controllers hold no business logic; services do not touch `req`/`res`.
- **Errors:** throw `AppError` with a code from `API_ERROR_CODES`; add new codes to the shared list.
- **Logging:** use the injected `Logger`; never `console.log`. Never log connection configs outside the logger (it redacts).
- **Styling:** semantic token utilities only (`bg-surface`, `text-fg-muted`). No raw palette classes, no inline hex colours in components.
- **Sizes in rem, never px**, so the interface scale applies everywhere. Check new screens at 1366×768 as well as on a large display.
- **Imports:** `@/…` alias inside `apps/web`; relative `.js`-suffixed imports in the server and shared packages (NodeNext).
- **Files** are kebab-case; React components are named exports.

## Adding things

- **A UI primitive:** add to `apps/web/src/components/ui/`, built on Radix where one exists, styled with tokens.
- **An API endpoint:** schema in `packages/shared` → service → controller → register in `apps/server/src/routes/` → document in `docs/API.md` → Supertest test.
- **A workspace screen:** build under `features/<feature>/` and render it from the route in `app/app-routes.tsx`.

## Testing notes

- Web tests render `<AppRoutes />` in a `MemoryRouter` and stub `fetch`; see `app/app-routes.test.tsx`.
- Server tests build the app with `createApp()` and use Supertest — no port is opened.
- MySQL-backed server tests live in `routes/connections.routes.test.ts` under `describe.skipIf(!mysql)`.
- Web tests use `test/fake-api.ts`, an in-memory implementation of the API contract.
- Zoho Services tests never load the real extension. They use `apps/server/src/zoho/test/fake-extension.ts`, a stand-in with the same layout and `zcode` calls. To try FRIDAY against the real extension, use your own `npm run dev`: activating it pulls from Mercurial and writes `~/.cide` and `~/VsCode-ZohoServices`, like VS Code. The Java tests are unit tests: launch-config resolution, argument splitting and JDK detection. The real language server and debugger are exercised by hand on a sample project.
- Playwright starts its own stack (web 5183, API 4320, data in `.jarvis-data/e2e`, wiped each run), so it can run while `npm run dev` is up.

## Troubleshooting

- **"Server offline" in the status bar:** the API is not running or port 4310 is taken. The server logs `EADDRINUSE` and exits in that case; change `JARVIS_PORT` in `.env` (the Vite proxy reads `JARVIS_API_URL`).
- **HTTP proxy environments:** if `http_proxy` is set, tools like `curl` may route `localhost` through the proxy and report 503. Use `curl --noproxy '*' …`. The Playwright config already exempts loopback.
- **esbuild install-script warning from npm:** harmless; esbuild works without its postinstall step on supported platforms.
