#!/usr/bin/env bash
# Periodic Python collector runner for EvoBioRadar (runs inside Docker collector service).
set -euo pipefail

API_URL="${EVOBIORADAR_API_URL:-http://api:3000}"
FAST_INTERVAL_SEC="${COLLECTOR_FAST_INTERVAL_SEC:-21600}"   # 6 hours: PubMed + Email newsletters
SLOW_INTERVAL_SEC="${COLLECTOR_SLOW_INTERVAL_SEC:-43200}"   # 12 hours: NCBI Datasets + EvolDir

STOP=0
trap 'STOP=1' TERM INT

sleep_interruptible() {
  local secs="$1"
  local elapsed=0
  while [[ "$STOP" -eq 0 && "$elapsed" -lt "$secs" ]]; do
    sleep 5
    elapsed=$((elapsed + 5))
  done
}

wait_for_api() {
  local tries=0
  while [[ "$STOP" -eq 0 && "$tries" -lt 30 ]]; do
    if python3 -c "import urllib.request; urllib.request.urlopen('${API_URL%/}/api/health', timeout=5)" >/dev/null 2>&1 \
      || python3 -c "import urllib.request; urllib.request.urlopen('${API_URL%/}/', timeout=5)" >/dev/null 2>&1; then
      return 0
    fi
    tries=$((tries + 1))
    sleep 5
  done
  return 1
}

echo "[collector] Starting EvoBioRadar collector loop against ${API_URL}"
STATE_DIR="${COLLECTOR_STATE_DIR:-/data/collector}"
if ! mkdir -p "$STATE_DIR" 2>/dev/null; then
  STATE_DIR="${TMPDIR:-/tmp}/evobioradar-collector"
  mkdir -p "$STATE_DIR"
fi
STATE_FILE="${STATE_DIR}/state.env"
STATUS_FILE="${STATE_DIR}/last-run.json"

last_slow=0
if [[ -f "$STATE_FILE" ]]; then
  saved_slow="$(grep -E '^LAST_SLOW=[0-9]+$' "$STATE_FILE" | tail -n 1 | cut -d= -f2 || true)"
  now_init="$(date +%s)"
  if [[ -n "$saved_slow" && "$saved_slow" -le "$now_init" ]]; then
    last_slow="$saved_slow"
    echo "[collector] Restored persisted LAST_SLOW=${last_slow} from ${STATE_FILE}"
  fi
fi

save_state() {
  local tmp="${STATE_FILE}.tmp"
  printf 'LAST_SLOW=%s\n' "$last_slow" > "$tmp" && mv -f "$tmp" "$STATE_FILE" || true
}

run_collector() {
  local label="$1"
  shift
  local rc=0
  if "$@"; then
    echo "[collector] [OK] ${label} completed"
  else
    rc=$?
    echo "[collector] [WARN] ${label} exited with code ${rc}" >&2
    cycle_failures+=("${label}(exit=${rc})")
  fi
}

while [[ "$STOP" -eq 0 ]]; do
  if [[ "${COLLECT_ENABLED:-false}" != "true" ]]; then
    echo "[collector] COLLECT_ENABLED is not true (current: ${COLLECT_ENABLED:-unset}); sleeping 300s..."
    sleep_interruptible 300
    continue
  fi

  if [[ -z "${INGEST_TOKEN:-}" || "${#INGEST_TOKEN}" -lt 16 ]]; then
    echo "[collector] INGEST_TOKEN missing or shorter than 16 chars; sleeping 600s..."
    sleep_interruptible 600
    continue
  fi

  if ! wait_for_api; then
    echo "[collector] API not reachable yet at ${API_URL}; retrying in 60s..."
    sleep_interruptible 60
    continue
  fi

  now_ts="$(date +%s)"
  cycle_failures=()
  echo "[collector] === Fast cycle ($(date '+%F %T')) ==="
  run_collector "pubmed.py" python3 /app/collectors/pubmed.py --days 3 --retmax 40 --api-base "$API_URL"
  if [[ ( -n "${EMAIL_HOT_IMAP_HOST:-}" && -n "${EMAIL_HOT_IMAP_USER:-}" && -n "${EMAIL_HOT_IMAP_PASS:-}" ) || ( -n "${GMAIL_SCHOLAR_IMAP_USER:-}" && -n "${GMAIL_SCHOLAR_IMAP_PASS:-}" ) ]]; then
    run_collector "email_hot.py" python3 /app/collectors/email_hot.py --days 3 --api-base "$API_URL"
  fi

  if [[ $((now_ts - last_slow)) -ge "$SLOW_INTERVAL_SEC" ]]; then
    echo "[collector] === Slow cycle ($(date '+%F %T')) ==="
    slow_before="${#cycle_failures[@]}"
    run_collector "ncbi_datasets.py" python3 /app/collectors/ncbi_datasets.py --days 7 --page-size 15 --api-base "$API_URL"
    run_collector "evoldir.py" python3 /app/collectors/evoldir.py --limit 30 --api-base "$API_URL"
    if [[ "${#cycle_failures[@]}" -eq "$slow_before" ]]; then
      last_slow="$now_ts"
      save_state
    else
      echo "[collector] [WARN] Slow cycle had failure(s); retaining previous LAST_SLOW=${last_slow} for retry next cycle" >&2
    fi
  fi

  failures_joined="$(printf '%s,' "${cycle_failures[@]:-}" | sed 's/,$//')"
  tmp_status="${STATUS_FILE}.tmp"
  printf '{"lastRunAt":"%s","lastSlowEpoch":%s,"failures":"%s"}\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$last_slow" "$failures_joined" > "$tmp_status" \
    && mv -f "$tmp_status" "$STATUS_FILE" || true

  if [[ "${#cycle_failures[@]}" -gt 0 ]]; then
    echo "[collector] Cycle finished with warnings: ${failures_joined}; sleeping ${FAST_INTERVAL_SEC}s..." >&2
  else
    echo "[collector] Cycle finished cleanly; sleeping ${FAST_INTERVAL_SEC}s..."
  fi
  sleep_interruptible "$FAST_INTERVAL_SEC"
done

echo "[collector] Shutting down cleanly."
