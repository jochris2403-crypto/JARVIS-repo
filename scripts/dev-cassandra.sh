#!/usr/bin/env bash
# Project-local Apache Cassandra node for V.E.R.O.N.I.C.A. development and tests.
#
# Separate from any Cassandra already on this machine: its own configuration and data
# (.jarvis-data/cassandra), loopback only, its own ports (CQL 9043, storage 7010,
# JMX 7299) and password authentication with a `stark` superuser whose random password
# is appended to .env.test (git-ignored) as JARVIS_TEST_CASSANDRA_*. The default
# `cassandra` superuser is given a random password too. Data centre: datacenter1.
#
# Usage: scripts/dev-cassandra.sh <init|start|stop|status|seed|reset>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="$ROOT/.jarvis-data/cassandra"
CONF="$BASE/conf"
PID_FILE="$BASE/cassandra.pid"
ENV_FILE="$ROOT/.env.test"
PORT="${JARVIS_DEV_CASSANDRA_PORT:-9043}"
HOME_DIR="${CASSANDRA_HOME_DIR:-/opt/homebrew/opt/cassandra}"
BIN="$HOME_DIR/bin"
[[ -x "$BIN/cassandra" ]] || { echo "error: Cassandra not found. Install it (e.g. brew install cassandra)." >&2; exit 1; }
command -v openssl >/dev/null || { echo "error: 'openssl' not found." >&2; exit 1; }
# Cassandra 5 runs on Java 11 or 17; Homebrew's formula brings 17.
export JAVA_HOME="${JAVA_HOME_CASSANDRA:-/opt/homebrew/opt/openjdk@17}"
export CASSANDRA_CONF="$CONF"
export MAX_HEAP_SIZE="${CASSANDRA_MAX_HEAP:-1G}" HEAP_NEWSIZE="${CASSANDRA_HEAP_NEW:-200M}"
export CASSANDRA_LOG_DIR="$BASE/logs"

password() { sed -n 's/^JARVIS_TEST_CASSANDRA_PASSWORD=//p' "$ENV_FILE"; }
cql() { "$BIN/cqlsh" 127.0.0.1 "$PORT" -u stark -p "$(password)" "$@"; }
running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }
ready() { "$BIN/cqlsh" 127.0.0.1 "$PORT" "$@" -e 'SELECT release_version FROM system.local' >/dev/null 2>&1; }

wait_ready() {
  for _ in $(seq 1 180); do
    ready "$@" && return 0
    running || { echo "error: Cassandra stopped; see $BASE/logs/system.log" >&2; exit 1; }
    sleep 1
  done
  echo "error: Cassandra did not accept CQL connections in 3 minutes; see $BASE/logs/system.log" >&2
  exit 1
}

start() {
  [[ -d "$CONF" ]] || { echo "error: not initialised. Run: scripts/dev-cassandra.sh init" >&2; exit 1; }
  if running; then echo "dev Cassandra already running on 127.0.0.1:$PORT"; return; fi
  "$BIN/cassandra" -p "$PID_FILE" >"$BASE/start.log" 2>&1
  wait_ready -u stark -p "$(password)"
  echo "dev Cassandra started on 127.0.0.1:$PORT"
}

stop() {
  if ! running; then echo "dev Cassandra is not running"; return; fi
  kill "$(cat "$PID_FILE")"
  for _ in $(seq 1 60); do running || break; sleep 1; done
  rm -f "$PID_FILE"
  echo "dev Cassandra stopped"
}

init() {
  if [[ -d "$CONF" ]]; then echo "already initialised at $BASE (use 'reset' to wipe it)"; return; fi
  mkdir -p "$BASE/data" "$BASE/logs"; chmod 700 "$ROOT/.jarvis-data" "$BASE"
  cp -R /opt/homebrew/etc/cassandra "$CONF"
  local yaml="$CONF/cassandra.yaml"
  sed -i '' \
    -e "s|^cluster_name:.*|cluster_name: 'STARK dev'|" \
    -e "s|^authenticator:.*|authenticator: PasswordAuthenticator|" \
    -e "s|^authorizer:.*|authorizer: CassandraAuthorizer|" \
    -e "s|^storage_port:.*|storage_port: 7010|" \
    -e "s|^ssl_storage_port:.*|ssl_storage_port: 7011|" \
    -e "s|^native_transport_port:.*|native_transport_port: $PORT|" \
    -e "s|^listen_address:.*|listen_address: 127.0.0.1|" \
    -e "s|^rpc_address:.*|rpc_address: 127.0.0.1|" \
    -e 's|- seeds: "127.0.0.1:7000"|- seeds: "127.0.0.1:7010"|' \
    "$yaml"
  cat >> "$yaml" <<YAML

# S.T.A.R.K. dev node
data_file_directories:
  - $BASE/data/data
commitlog_directory: $BASE/data/commitlog
saved_caches_directory: $BASE/data/saved_caches
hints_directory: $BASE/data/hints
cdc_raw_directory: $BASE/data/cdc_raw
YAML
  sed -i '' -e 's|^JMX_PORT="7199"|JMX_PORT="7299"|' "$CONF/cassandra-env.sh"

  "$BIN/cassandra" -p "$PID_FILE" >"$BASE/start.log" 2>&1
  # The default superuser exists until we replace it.
  wait_ready -u cassandra -p cassandra
  local pw admin; pw="$(openssl rand -hex 18)"; admin="$(openssl rand -hex 18)"
  "$BIN/cqlsh" 127.0.0.1 "$PORT" -u cassandra -p cassandra -e \
    "CREATE ROLE stark WITH PASSWORD = '$pw' AND SUPERUSER = true AND LOGIN = true;"
  "$BIN/cqlsh" 127.0.0.1 "$PORT" -u stark -p "$pw" -e \
    "ALTER ROLE cassandra WITH PASSWORD = '$admin' AND SUPERUSER = false;"
  ( umask 077
    touch "$ENV_FILE"
    grep -v '^JARVIS_TEST_CASSANDRA_' "$ENV_FILE" > "$ENV_FILE.tmp" || true
    printf 'JARVIS_TEST_CASSANDRA_HOST=127.0.0.1\nJARVIS_TEST_CASSANDRA_PORT=%s\nJARVIS_TEST_CASSANDRA_USER=stark\nJARVIS_TEST_CASSANDRA_PASSWORD=%s\nJARVIS_TEST_CASSANDRA_DC=datacenter1\n' "$PORT" "$pw" >> "$ENV_FILE.tmp"
    mv "$ENV_FILE.tmp" "$ENV_FILE"
  )
  seed
  echo "ready on 127.0.0.1:$PORT. Credentials written to .env.test (git-ignored)."
}

# A demo keyspace to try V.E.R.O.N.I.C.A. on (tests create and drop their own).
seed() {
  running || start
  local file="$BASE/seed.cql"
  cat > "$file" <<'CQL'
DROP KEYSPACE IF EXISTS stark_demo;
CREATE KEYSPACE stark_demo WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};
CREATE TABLE stark_demo.heroes (id uuid PRIMARY KEY, name text, alias text, powers set<text>, joined date);
CREATE TABLE stark_demo.suit_readings (
  suit text, day date, at timestamp, power_pct int, notes text,
  PRIMARY KEY ((suit, day), at)
) WITH CLUSTERING ORDER BY (at DESC);
CREATE INDEX heroes_alias_idx ON stark_demo.heroes (alias);
INSERT INTO stark_demo.heroes (id, name, alias, powers, joined) VALUES (uuid(), 'Tony Stark', 'Iron Man', {'genius', 'armour'}, '2008-05-02');
INSERT INTO stark_demo.heroes (id, name, alias, powers, joined) VALUES (uuid(), 'Peter Parker', 'Spider-Man', {'agility'}, '2016-05-06');
INSERT INTO stark_demo.suit_readings (suit, day, at, power_pct, notes) VALUES ('Mark L', '2026-12-04', '2026-12-04 09:00:00+0000', 98, 'nominal');
INSERT INTO stark_demo.suit_readings (suit, day, at, power_pct, notes) VALUES ('Mark L', '2026-12-04', '2026-12-04 10:00:00+0000', 91, 'flight test');
CQL
  cql -f "$file"
  rm -f "$file"
  echo "seeded keyspace stark_demo"
}

case "${1:-}" in
  init) init ;;
  start) start ;;
  stop) stop ;;
  seed) seed ;;
  status) if running; then echo "running on 127.0.0.1:$PORT (pid $(cat "$PID_FILE"))"; else echo "stopped"; fi ;;
  reset) stop; rm -rf "$BASE"; init ;;
  *) echo "usage: $0 <init|start|stop|status|seed|reset>" >&2; exit 2 ;;
esac
