#!/usr/bin/env bash
# Project-local ClickHouse server for V.E.R.O.N.I.C.A. development.
#
# Separate from any ClickHouse on this machine: its own configuration and data
# (.jarvis-data/clickhouse), loopback only, its own ports (HTTP 8124, native 9001) and a
# `stark` user whose random password is appended to .env.test (git-ignored) as
# JARVIS_TEST_CLICKHOUSE_*. The built-in `default` user gets a random password too.
#
# The binary: `clickhouse` on PATH, $CLICKHOUSE_BIN, or the macOS build downloaded to
# .jarvis-data/downloads/clickhouse-macos-aarch64 (curl https://clickhouse.com/ | sh).
#
# Usage: scripts/dev-clickhouse.sh <init|start|stop|status|seed|reset>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="$ROOT/.jarvis-data/clickhouse"
PID_FILE="$BASE/clickhouse.pid"
ENV_FILE="$ROOT/.env.test"
PORT="${JARVIS_DEV_CLICKHOUSE_PORT:-8124}"
TCP_PORT="${JARVIS_DEV_CLICKHOUSE_TCP_PORT:-9001}"

BIN="${CLICKHOUSE_BIN:-}"
if [[ -z "$BIN" ]]; then
  if command -v clickhouse >/dev/null; then BIN="$(command -v clickhouse)"
  elif [[ -x "$ROOT/.jarvis-data/downloads/clickhouse-macos-aarch64" ]]; then BIN="$ROOT/.jarvis-data/downloads/clickhouse-macos-aarch64"
  fi
fi
[[ -n "$BIN" && -x "$BIN" ]] || {
  echo "error: ClickHouse not found. Install it (brew install --cask clickhouse) or set CLICKHOUSE_BIN." >&2
  exit 1
}
command -v openssl >/dev/null || { echo "error: 'openssl' not found." >&2; exit 1; }

password() { sed -n 's/^JARVIS_TEST_CLICKHOUSE_PASSWORD=//p' "$ENV_FILE"; }
running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }
sql() { curl -sS --fail-with-body -u "stark:$(password)" "http://127.0.0.1:$PORT/" --data-binary @-; }

start() {
  [[ -f "$BASE/config.xml" ]] || { echo "error: not initialised. Run: scripts/dev-clickhouse.sh init" >&2; exit 1; }
  if running; then echo "dev ClickHouse already running on http://127.0.0.1:$PORT"; return; fi
  "$BIN" server --config-file="$BASE/config.xml" --pid-file="$PID_FILE" --daemon
  for _ in $(seq 1 60); do
    curl -sf "http://127.0.0.1:$PORT/ping" >/dev/null 2>&1 && { echo "dev ClickHouse started on http://127.0.0.1:$PORT"; return; }
    sleep 1
  done
  echo "error: ClickHouse did not answer in 60 s; see $BASE/logs/" >&2
  exit 1
}

stop() {
  if ! running; then echo "dev ClickHouse is not running"; return; fi
  kill "$(cat "$PID_FILE")"
  for _ in $(seq 1 30); do running || break; sleep 1; done
  rm -f "$PID_FILE"
  echo "dev ClickHouse stopped"
}

init() {
  if [[ -f "$BASE/config.xml" ]]; then echo "already initialised ($BASE)"; return; fi
  mkdir -p "$BASE"/{data,tmp,user_files,logs,access}
  local pass default_pass
  pass="$(openssl rand -hex 16)"
  default_pass="$(openssl rand -hex 16)"
  cat >"$BASE/config.xml" <<XML
<clickhouse>
  <logger>
    <level>warning</level>
    <log>$BASE/logs/server.log</log>
    <errorlog>$BASE/logs/error.log</errorlog>
  </logger>
  <listen_host>127.0.0.1</listen_host>
  <http_port>$PORT</http_port>
  <tcp_port>$TCP_PORT</tcp_port>
  <path>$BASE/data/</path>
  <tmp_path>$BASE/tmp/</tmp_path>
  <user_files_path>$BASE/user_files/</user_files_path>
  <user_directories>
    <users_xml><path>$BASE/users.xml</path></users_xml>
    <local_directory><path>$BASE/access/</path></local_directory>
  </user_directories>
  <mark_cache_size>268435456</mark_cache_size>
</clickhouse>
XML
  cat >"$BASE/users.xml" <<XML
<clickhouse>
  <profiles><default><max_memory_usage>4000000000</max_memory_usage></default></profiles>
  <quotas><default/></quotas>
  <users>
    <default>
      <password_sha256_hex>$(printf %s "$default_pass" | openssl dgst -sha256 -r | cut -d' ' -f1)</password_sha256_hex>
      <networks><ip>127.0.0.1</ip></networks>
      <profile>default</profile><quota>default</quota>
    </default>
    <stark>
      <password_sha256_hex>$(printf %s "$pass" | openssl dgst -sha256 -r | cut -d' ' -f1)</password_sha256_hex>
      <networks><ip>127.0.0.1</ip><ip>::1</ip></networks>
      <profile>default</profile><quota>default</quota>
      <access_management>1</access_management>
    </stark>
  </users>
</clickhouse>
XML
  chmod 600 "$BASE/users.xml"
  touch "$ENV_FILE"
  sed -i.bak '/^JARVIS_TEST_CLICKHOUSE_/d' "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  {
    echo "JARVIS_TEST_CLICKHOUSE_HOST=127.0.0.1"
    echo "JARVIS_TEST_CLICKHOUSE_PORT=$PORT"
    echo "JARVIS_TEST_CLICKHOUSE_USER=stark"
    echo "JARVIS_TEST_CLICKHOUSE_PASSWORD=$pass"
  } >>"$ENV_FILE"
  echo "initialised $BASE (user stark, password in .env.test)"
  start
  seed
}

seed() {
  running || start
  sql <<<"CREATE DATABASE IF NOT EXISTS stark_demo" >/dev/null
  sql <<<"CREATE TABLE IF NOT EXISTS stark_demo.hits (
    id UInt64, ts DateTime('UTC'), url String, country LowCardinality(String),
    ms UInt32 DEFAULT 0, tags Array(String),
    INDEX url_bf url TYPE bloom_filter GRANULARITY 4
  ) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (ts, id)
  COMMENT 'Page hits, generated'" >/dev/null
  sql <<<"TRUNCATE TABLE stark_demo.hits" >/dev/null
  sql <<<"INSERT INTO stark_demo.hits SELECT number, toDateTime('2026-11-01 00:00:00', 'UTC') + number * 37,
    concat('https://stark.example/', ['arc-reactor','mark-85','edith','friday','veronica'][number % 5 + 1]),
    ['IN','US','GB','DE','JP'][number % 5 + 1], number % 900, [toString(number % 3)]
    FROM numbers(100000)" >/dev/null
  sql <<<"CREATE VIEW IF NOT EXISTS stark_demo.hits_by_day AS
    SELECT toDate(ts) AS day, count() AS hits, avg(ms) AS avg_ms FROM stark_demo.hits GROUP BY day" >/dev/null
  echo "seeded stark_demo (hits: 100000 rows, view hits_by_day)"
}

case "${1:-}" in
  init) init ;;
  start) start ;;
  stop) stop ;;
  status) if running; then echo "dev ClickHouse running on http://127.0.0.1:$PORT"; else echo "dev ClickHouse is not running"; fi ;;
  seed) seed ;;
  reset) stop; rm -rf "$BASE"; sed -i.bak '/^JARVIS_TEST_CLICKHOUSE_/d' "$ENV_FILE" 2>/dev/null && rm -f "$ENV_FILE.bak"; init ;;
  *) echo "usage: $0 <init|start|stop|status|seed|reset>" >&2; exit 2 ;;
esac
