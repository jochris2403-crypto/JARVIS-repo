#!/usr/bin/env bash
# Project-local Redis instance for H.O.M.E.R. development and tests.
#
# Separate from any Redis already on this machine: its own directory
# (.jarvis-data/redis), its own port (6380, loopback only) and a random password.
# Credentials are appended to .env.test (git-ignored) as JARVIS_TEST_REDIS_*.
#
# Usage: scripts/dev-redis.sh <init|start|stop|status|seed|reset>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="$ROOT/.jarvis-data/redis"
PID_FILE="$BASE/redis.pid"
CONF="$BASE/redis.conf"
ENV_FILE="$ROOT/.env.test"
PORT="${JARVIS_DEV_REDIS_PORT:-6380}"

need() { command -v "$1" >/dev/null || { echo "error: '$1' not found. Install Redis (e.g. brew install redis)." >&2; exit 1; }; }
need redis-server; need redis-cli; need openssl

running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }
password() { sed -n 's/^requirepass //p' "$CONF"; }
cli() { REDISCLI_AUTH="$(password)" redis-cli -h 127.0.0.1 -p "$PORT" --no-auth-warning "$@"; }

start() {
  [[ -f "$CONF" ]] || { echo "error: not initialised. Run: scripts/dev-redis.sh init" >&2; exit 1; }
  if running; then echo "dev Redis already running on 127.0.0.1:$PORT"; return; fi
  redis-server "$CONF"
  for _ in $(seq 1 40); do cli ping >/dev/null 2>&1 && break; sleep 0.25; done
  cli ping >/dev/null || { echo "error: redis-server did not start; see $BASE/redis.log" >&2; exit 1; }
  echo "dev Redis started on 127.0.0.1:$PORT"
}

stop() {
  if ! running; then echo "dev Redis is not running"; return; fi
  cli shutdown nosave >/dev/null 2>&1 || kill "$(cat "$PID_FILE")"
  for _ in $(seq 1 40); do running || break; sleep 0.25; done
  echo "dev Redis stopped"
}

init() {
  if [[ -f "$CONF" ]]; then echo "already initialised at $BASE (use 'reset' to wipe it)"; return; fi
  mkdir -p "$BASE"; chmod 700 "$ROOT/.jarvis-data" "$BASE"
  local pw; pw="$(openssl rand -hex 18)"
  ( umask 077
    cat > "$CONF" <<CONF
port $PORT
bind 127.0.0.1
protected-mode yes
daemonize yes
pidfile $PID_FILE
logfile $BASE/redis.log
dir $BASE
save ""
appendonly no
databases 16
requirepass $pw
CONF
    # Replace any earlier Redis lines, keep the MySQL ones.
    touch "$ENV_FILE"
    grep -v '^JARVIS_TEST_REDIS_' "$ENV_FILE" > "$ENV_FILE.tmp" || true
    printf 'JARVIS_TEST_REDIS_HOST=127.0.0.1\nJARVIS_TEST_REDIS_PORT=%s\nJARVIS_TEST_REDIS_PASSWORD=%s\n' "$PORT" "$pw" >> "$ENV_FILE.tmp"
    mv "$ENV_FILE.tmp" "$ENV_FILE"
  )
  start
  seed
  echo "ready. Credentials written to .env.test (git-ignored)."
}

# Demo keys in database 0 for trying H.O.M.E.R. (tests use databases 10-15).
seed() {
  running || start
  cli -n 0 flushdb >/dev/null
  cli -n 0 set app:name "S.T.A.R.K. demo" >/dev/null
  cli -n 0 set app:counter 42 >/dev/null
  cli -n 0 set session:tony '{"user":"tony","role":"admin"}' EX 86400 >/dev/null
  cli -n 0 hset user:1 name "Tony Stark" email tony@stark.example suit "Mark L" >/dev/null
  cli -n 0 hset user:2 name "Pepper Potts" email pepper@stark.example >/dev/null
  cli -n 0 rpush queue:jobs build test deploy >/dev/null
  cli -n 0 sadd tags:avengers iron-man hulk thor widow >/dev/null
  cli -n 0 zadd leaderboard 3000 tony 2500 peter 1800 happy >/dev/null
  cli -n 0 xadd events:log '*' type login user tony >/dev/null
  cli -n 0 xadd events:log '*' type deploy service jarvis >/dev/null
  echo "seeded database 0"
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
