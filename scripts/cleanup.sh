#!/usr/bin/env bash
# Safe maintenance cleanup for EvoBioRadar / AIHOT.
# Removes Python bytecode caches, dangling Docker images, and stale BuildKit cache (>24h).
# NEVER touches Docker volumes (aihot_db, aihot_data, aihot_caddy) or .data/bookmarks/evobio-bookmarks.json.
set -euo pipefail

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
elif [[ $# -gt 0 ]]; then
  echo "Usage: $0 [--dry-run]" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/3] Python bytecode caches & macOS .DS_Store under $ROOT_DIR"
PY_CACHES="$(find "$ROOT_DIR" \( -path "$ROOT_DIR/.git" -o -path "$ROOT_DIR/node_modules" \) -prune -o \( -type d -name "__pycache__" -o -type f \( -name "*.pyc" -o -name "*.pyo" -o -name ".DS_Store" \) \) -print)"
if [[ -z "$PY_CACHES" ]]; then
  echo "    No __pycache__, *.pyc/*.pyo, or .DS_Store files found."
else
  echo "$PY_CACHES" | sed 's/^/    /'
  if [[ "$DRY_RUN" -eq 0 ]]; then
    find "$ROOT_DIR" \( -path "$ROOT_DIR/.git" -o -path "$ROOT_DIR/node_modules" \) -prune -o -type f \( -name "*.pyc" -o -name "*.pyo" -o -name ".DS_Store" \) -delete
    find "$ROOT_DIR" \( -path "$ROOT_DIR/.git" -o -path "$ROOT_DIR/node_modules" \) -prune -o -type d -name "__pycache__" -exec rm -rf {} +
    echo "    Removed."
  else
    echo "    (dry-run: skipped deletion)"
  fi
fi

echo "==> [2/3] Check large root SQL backup dumps (never auto-deleted)"
SQL_DUMPS="$(find "$ROOT_DIR" -maxdepth 1 -type f -name "*.sql" -print)"
if [[ -z "$SQL_DUMPS" ]]; then
  echo "    No root *.sql dump files found."
else
  ls -lh "$ROOT_DIR"/*.sql | sed 's/^/    /'
  echo "    Tip: once verified restored on Mac mini, you can remove them manually to save disk."
fi

echo "==> [3/3] Safe Docker cache cleanup (volumes are NEVER touched)"
if ! command -v docker >/dev/null 2>&1; then
  echo "    docker CLI not installed; skipping."
elif ! docker info >/dev/null 2>&1; then
  echo "    Docker daemon not reachable; skipping."
else
  echo "    Before:"
  docker system df | sed 's/^/    /'
  if [[ "$DRY_RUN" -eq 0 ]]; then
    docker image prune -f | sed 's/^/    /'
    docker builder prune -f --filter "until=24h" | sed 's/^/    /'
    echo "    After:"
    docker system df | sed 's/^/    /'
  else
    echo "    (dry-run: would run 'docker image prune -f' and 'docker builder prune -f --filter until=24h')"
  fi
fi

echo "Done. Protected data untouched: Docker volumes (db/data/caddy) and .data/bookmarks/evobio-bookmarks.json."
