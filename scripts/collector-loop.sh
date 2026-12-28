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
last_slow=0

while [[ "$STOP" -eq 0 ]]; do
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
  echo "[collector] === Fast cycle ($(date '+%F %T')) ==="
  python3 /app/collectors/pubmed.py --days 3 --retmax 40 --api-base "$API_URL" || echo "[collector] pubmed.py failed (ignored)"
  if [[ ( -n "${EMAIL_HOT_IMAP_HOST:-}" && -n "${EMAIL_HOT_IMAP_USER:-}" && -n "${EMAIL_HOT_IMAP_PASS:-}" ) || ( -n "${GMAIL_SCHOLAR_IMAP_USER:-}" && -n "${GMAIL_SCHOLAR_IMAP_PASS:-}" ) ]]; then
    python3 /app/collectors/email_hot.py --days 3 --api-base "$API_URL" || echo "[collector] email_hot.py failed (ignored)"
  fi

  if [[ $((now_ts - last_slow)) -ge "$SLOW_INTERVAL_SEC" ]]; then
    echo "[collector] === Slow cycle ($(date '+%F %T')) ==="
    python3 /app/collectors/ncbi_datasets.py --days 7 --page-size 15 --api-base "$API_URL" || echo "[collector] ncbi_datasets.py failed (ignored)"
    python3 /app/collectors/evoldir.py --limit 30 --api-base "$API_URL" || echo "[collector] evoldir.py failed (ignored)"
    last_slow="$now_ts"
  fi

  echo "[collector] Cycle finished; sleeping ${FAST_INTERVAL_SEC}s..."
  sleep_interruptible "$FAST_INTERVAL_SEC"
done

echo "[collector] Shutting down cleanly."
