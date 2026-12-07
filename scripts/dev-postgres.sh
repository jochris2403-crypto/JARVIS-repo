#!/usr/bin/env bash
# Project-local PostgreSQL instance for V.E.R.O.N.I.C.A. development and tests.
#
# Separate from any PostgreSQL already on this machine: its own data directory
# (.jarvis-data/postgres), its own port (5433, loopback only, no Unix socket outside
# that directory) and a random password for the `stark` superuser. Credentials are
# appended to .env.test (git-ignored) as JARVIS_TEST_PG_*.
#
# Usage: scripts/dev-postgres.sh <init|start|stop|status|seed|reset>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="$ROOT/.jarvis-data/postgres"
DATA="$BASE/data"
ENV_FILE="$ROOT/.env.test"
PORT="${JARVIS_DEV_PG_PORT:-5433}"
PG_BIN="${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
[[ -x "$PG_BIN/pg_ctl" ]] || PG_BIN="$(dirname "$(command -v pg_ctl 2>/dev/null || echo /missing/pg_ctl)")"
[[ -x "$PG_BIN/pg_ctl" ]] || { echo "error: PostgreSQL not found. Install it (e.g. brew install postgresql@17)." >&2; exit 1; }
command -v openssl >/dev/null || { echo "error: 'openssl' not found." >&2; exit 1; }

password() { sed -n 's/^JARVIS_TEST_PG_PASSWORD=//p' "$ENV_FILE"; }
psql_() { PGPASSWORD="$(password)" "$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U stark -v ON_ERROR_STOP=1 -q "$@"; }
running() { "$PG_BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; }

start() {
  [[ -d "$DATA" ]] || { echo "error: not initialised. Run: scripts/dev-postgres.sh init" >&2; exit 1; }
  if running; then echo "dev PostgreSQL already running on 127.0.0.1:$PORT"; return; fi
  "$PG_BIN/pg_ctl" -D "$DATA" -l "$BASE/postgres.log" -w -t 60 start >/dev/null
  echo "dev PostgreSQL started on 127.0.0.1:$PORT"
}

stop() {
  if ! running; then echo "dev PostgreSQL is not running"; return; fi
  "$PG_BIN/pg_ctl" -D "$DATA" -m fast -w stop >/dev/null
  echo "dev PostgreSQL stopped"
}

init() {
  if [[ -d "$DATA" ]]; then echo "already initialised at $BASE (use 'reset' to wipe it)"; return; fi
  mkdir -p "$BASE"; chmod 700 "$ROOT/.jarvis-data" "$BASE"
  local pw; pw="$(openssl rand -hex 18)"
  ( umask 077
    printf '%s\n' "$pw" > "$BASE/pwfile"
    "$PG_BIN/initdb" -D "$DATA" -U stark --pwfile="$BASE/pwfile" --auth=scram-sha-256 \
      --encoding=UTF8 --locale=C >/dev/null
    rm -f "$BASE/pwfile"
    cat >> "$DATA/postgresql.conf" <<CONF

# S.T.A.R.K. dev instance
listen_addresses = '127.0.0.1'
port = $PORT
unix_socket_directories = '$BASE'
CONF
    touch "$ENV_FILE"
    grep -v '^JARVIS_TEST_PG_' "$ENV_FILE" > "$ENV_FILE.tmp" || true
    printf 'JARVIS_TEST_PG_HOST=127.0.0.1\nJARVIS_TEST_PG_PORT=%s\nJARVIS_TEST_PG_USER=stark\nJARVIS_TEST_PG_PASSWORD=%s\n' "$PORT" "$pw" >> "$ENV_FILE.tmp"
    mv "$ENV_FILE.tmp" "$ENV_FILE"
  )
  start
  seed
  echo "ready. Credentials written to .env.test (git-ignored)."
}

# A demo database to try V.E.R.O.N.I.C.A. on (tests create and drop their own).
seed() {
  running || start
  psql_ -d postgres -c 'DROP DATABASE IF EXISTS stark_demo' -c 'CREATE DATABASE stark_demo'
  psql_ -d stark_demo <<'SQL'
CREATE SCHEMA shop;
CREATE TABLE public.heroes (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  alias text,
  powers text[] NOT NULL DEFAULT '{}',
  profile jsonb,
  joined_on date NOT NULL DEFAULT current_date
);
CREATE TABLE public.suits (
  id serial PRIMARY KEY,
  hero_id integer NOT NULL REFERENCES public.heroes(id) ON DELETE CASCADE,
  mark text NOT NULL,
  weight_kg numeric(6,2),
  CONSTRAINT suits_mark_unique UNIQUE (hero_id, mark)
);
CREATE INDEX suits_hero_idx ON public.suits(hero_id);
CREATE TABLE shop.products (id bigserial PRIMARY KEY, sku text NOT NULL UNIQUE, title text NOT NULL, price numeric(10,2) NOT NULL CHECK (price >= 0));
CREATE TABLE shop.orders (id bigserial PRIMARY KEY, hero_id integer REFERENCES public.heroes(id), placed_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE shop.order_items (
  order_id bigint REFERENCES shop.orders(id) ON DELETE CASCADE,
  product_id bigint REFERENCES shop.products(id),
  quantity integer NOT NULL DEFAULT 1,
  PRIMARY KEY (order_id, product_id)
);
CREATE VIEW public.hero_suits AS SELECT h.name, s.mark FROM public.heroes h JOIN public.suits s ON s.hero_id = h.id;
INSERT INTO public.heroes (name, alias, powers, profile) VALUES
  ('Tony Stark', 'Iron Man', '{genius,armour}', '{"city": "Malibu"}'),
  ('Peter Parker', 'Spider-Man', '{agility,webs}', '{"city": "Queens"}'),
  ('Natasha Romanoff', 'Black Widow', '{espionage}', NULL);
INSERT INTO public.suits (hero_id, mark, weight_kg) VALUES (1, 'Mark III', 225.5), (1, 'Mark L', 40), (2, 'Iron Spider', 12.3);
INSERT INTO shop.products (sku, title, price) VALUES ('ARC-1', 'Arc reactor', 999.99), ('WEB-9', 'Web fluid', 12.5);
INSERT INTO shop.orders (hero_id) VALUES (2);
INSERT INTO shop.order_items VALUES (1, 2, 4);
SQL
  echo "seeded database stark_demo (schemas public and shop)"
}

case "${1:-}" in
  init) init ;;
  start) start ;;
  stop) stop ;;
  seed) seed ;;
  status) if running; then echo "running on 127.0.0.1:$PORT"; else echo "stopped"; fi ;;
  reset) stop; rm -rf "$BASE"; init ;;
  *) echo "usage: $0 <init|start|stop|status|seed|reset>" >&2; exit 2 ;;
esac
