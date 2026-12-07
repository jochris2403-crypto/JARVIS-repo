#!/usr/bin/env bash
# Project-local Elasticsearch node for V.E.R.O.N.I.C.A. development.
#
# Separate from any Elasticsearch on this machine: its own copy, configuration and data
# (.jarvis-data/elasticsearch), loopback only, its own ports (HTTP 9201, transport
# 9301), single-node, security on over plain HTTP, and an `elastic` password that is
# appended to .env.test (git-ignored) as JARVIS_TEST_ELASTIC_*.
#
# The distribution: .jarvis-data/downloads/es.tar.gz (or $ES_TARBALL), e.g.
#   curl -L -o .jarvis-data/downloads/es.tar.gz \
#     https://artifacts.elastic.co/downloads/elasticsearch/elasticsearch-9.4.0-darwin-aarch64.tar.gz
#
# Usage: scripts/dev-elastic.sh <init|start|stop|status|seed|reset>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="$ROOT/.jarvis-data/elasticsearch"
HOME_DIR="$BASE/home"
PID_FILE="$BASE/elasticsearch.pid"
ENV_FILE="$ROOT/.env.test"
PORT="${JARVIS_DEV_ELASTIC_PORT:-9201}"
TRANSPORT_PORT="${JARVIS_DEV_ELASTIC_TRANSPORT_PORT:-9301}"
TARBALL="${ES_TARBALL:-$ROOT/.jarvis-data/downloads/es.tar.gz}"
export ES_JAVA_OPTS="${ES_JAVA_OPTS:--Xms512m -Xmx512m}"
export ES_PATH_CONF="$BASE/config"

password() { sed -n 's/^JARVIS_TEST_ELASTIC_PASSWORD=//p' "$ENV_FILE"; }
running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }
es() {
  local method="$1" path="$2"
  shift 2
  curl -sS --fail-with-body -u "elastic:$(password)" -X "$method" "http://127.0.0.1:$PORT$path" \
    -H 'Content-Type: application/json' "$@"
}

start() {
  [[ -d "$ES_PATH_CONF" ]] || { echo "error: not initialised. Run: scripts/dev-elastic.sh init" >&2; exit 1; }
  if running; then echo "dev Elasticsearch already running on http://127.0.0.1:$PORT"; return; fi
  "$HOME_DIR/bin/elasticsearch" -d -p "$PID_FILE" >"$BASE/start.log" 2>&1
  for _ in $(seq 1 120); do
    curl -sf -u "elastic:$(password)" "http://127.0.0.1:$PORT/_cluster/health" >/dev/null 2>&1 && {
      echo "dev Elasticsearch started on http://127.0.0.1:$PORT"
      return
    }
    sleep 1
  done
  echo "error: Elasticsearch did not answer in 2 minutes; see $BASE/logs/" >&2
  exit 1
}

stop() {
  if ! running; then echo "dev Elasticsearch is not running"; return; fi
  kill "$(cat "$PID_FILE")"
  for _ in $(seq 1 60); do running || break; sleep 1; done
  rm -f "$PID_FILE"
  echo "dev Elasticsearch stopped"
}

init() {
  if [[ -d "$ES_PATH_CONF" ]]; then echo "already initialised ($BASE)"; return; fi
  [[ -f "$TARBALL" ]] || { echo "error: no Elasticsearch tarball at $TARBALL (see the header of this script)." >&2; exit 1; }
  command -v openssl >/dev/null || { echo "error: 'openssl' not found." >&2; exit 1; }
  mkdir -p "$HOME_DIR" "$BASE/data" "$BASE/logs"
  tar -xzf "$TARBALL" -C "$HOME_DIR" --strip-components=1
  cp -R "$HOME_DIR/config" "$ES_PATH_CONF"
  cat >"$ES_PATH_CONF/elasticsearch.yml" <<YML
cluster.name: stark-dev
node.name: stark-dev-1
path.data: $BASE/data
path.logs: $BASE/logs
network.host: 127.0.0.1
http.port: $PORT
transport.port: $TRANSPORT_PORT
discovery.type: single-node
xpack.security.enabled: true
xpack.security.http.ssl.enabled: false
xpack.security.transport.ssl.enabled: false
xpack.ml.enabled: false
ingest.geoip.downloader.enabled: false
YML
  local pass
  pass="$(openssl rand -hex 16)"
  "$HOME_DIR/bin/elasticsearch-keystore" create >/dev/null 2>&1 || true
  printf %s "$pass" | "$HOME_DIR/bin/elasticsearch-keystore" add -x -f bootstrap.password
  touch "$ENV_FILE"
  sed -i.bak '/^JARVIS_TEST_ELASTIC_/d' "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  {
    echo "JARVIS_TEST_ELASTIC_HOST=127.0.0.1"
    echo "JARVIS_TEST_ELASTIC_PORT=$PORT"
    echo "JARVIS_TEST_ELASTIC_USER=elastic"
    echo "JARVIS_TEST_ELASTIC_PASSWORD=$pass"
  } >>"$ENV_FILE"
  echo "initialised $BASE (user elastic, password in .env.test)"
  start
  seed
}

seed() {
  running || start
  es DELETE /products >/dev/null 2>&1 || true
  es PUT /products -d '{
    "settings": { "number_of_shards": 1, "number_of_replicas": 0 },
    "mappings": { "properties": {
      "name": { "type": "text", "fields": { "keyword": { "type": "keyword" } } },
      "category": { "type": "keyword" }, "price": { "type": "long" },
      "released": { "type": "date" },
      "stock": { "properties": { "warehouse": { "type": "keyword" }, "count": { "type": "integer" } } }
    } } }' >/dev/null
  es POST '/_bulk?refresh=true' -H 'Content-Type: application/x-ndjson' --data-binary @- >/dev/null <<'NDJSON'
{"index":{"_index":"products","_id":"1"}}
{"name":"Arc reactor","category":"power","price":1000000,"released":"2008-05-02","stock":{"warehouse":"malibu","count":2}}
{"index":{"_index":"products","_id":"2"}}
{"name":"Repulsor glove","category":"armor","price":250000,"released":"2008-05-02","stock":{"warehouse":"malibu","count":6}}
{"index":{"_index":"products","_id":"3"}}
{"name":"Mark 85 helmet","category":"armor","price":500000,"released":"2019-04-26","stock":{"warehouse":"avengers","count":1}}
{"index":{"_index":"products","_id":"4"}}
{"name":"Nano gauntlet","category":"armor","price":900000,"released":"2019-04-26","stock":{"warehouse":"avengers","count":1}}
{"index":{"_index":"products","_id":"5"}}
{"name":"E.D.I.T.H. glasses","category":"tech","price":750000,"released":"2019-07-02","stock":{"warehouse":"malibu","count":1}}
NDJSON
  es POST /_aliases -d '{ "actions": [ { "add": { "index": "products", "alias": "shop" } } ] }' >/dev/null
  echo "seeded index products (5 documents) and alias shop"
}

case "${1:-}" in
  init) init ;;
  start) start ;;
  stop) stop ;;
  status) if running; then echo "dev Elasticsearch running on http://127.0.0.1:$PORT"; else echo "dev Elasticsearch is not running"; fi ;;
  seed) seed ;;
  reset) stop; rm -rf "$BASE"; init ;;
  *) echo "usage: $0 <init|start|stop|status|seed|reset>" >&2; exit 2 ;;
esac
