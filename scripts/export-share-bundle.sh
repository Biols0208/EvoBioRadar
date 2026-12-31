#!/usr/bin/env bash
# Safe privacy check, public-literature DB seed export, and clean share bundle builder for EvoBioRadar.
#
# Usage:
#   bash scripts/export-share-bundle.sh --check
#   bash scripts/export-share-bundle.sh --db-only [out.sql.gz]
#   bash scripts/export-share-bundle.sh --bundle [--with-db share-bundle/evobioradar_public_literature_seed.sql.gz]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

MODE="bundle"
DB_OUT="share-bundle/evobioradar_public_literature_seed.sql.gz"
WITH_DB=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check)
      MODE="check"
      shift
      ;;
    --db-only)
      MODE="db-only"
      if [[ $# -ge 2 && "${2:-}" != --* ]]; then
        DB_OUT="$2"
        shift 2
      else
        shift
      fi
      ;;
    --bundle)
      MODE="bundle"
      shift
      ;;
    --with-db)
      if [[ $# -lt 2 ]]; then
        echo "Error: --with-db requires a file path" >&2
        exit 1
      fi
      WITH_DB="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

run_privacy_check() {
  echo "==> Scanning tracked/shareable files for personal sensitive info..."
  local pattern allow_pattern matches="" extra_pat=""
  pattern='100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+|192\.168\.[0-9]+\.[0-9]+|[A-Za-z0-9._%+-]+@(gmail|qq|163|126|yeah|outlook|hotmail|foxmail|icloud|edu\.cn|ac\.cn)\.[A-Za-z.]+|/Users/[A-Za-z0-9._-]+|[a-z0-9]{10,}\.[a-z0-9-]+\.run|sk-(proj|ant|or-v1|live)-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|BEGIN [A-Z ]*PRIVATE KEY|SCT[A-Za-z0-9]{15,}|sctp[A-Za-z0-9]{15,}'
  allow_pattern='(your-email@qq\.com|your\.email@gmail\.com|YOUR_USERNAME|100\.64\.0\.[12]|100\.100\.100\.200|172\.16\.0\.1|172\.18\.0\.3|192\.168\.1\.[19]|192\.168\.65\.254)'

  # Optional local, gitignored deny-list (one extended regex per non-empty, non-comment line)
  if [[ -f "$ROOT_DIR/.privacy-deny.txt" ]]; then
    extra_pat="$(grep -v -E '^\s*(#|$)' "$ROOT_DIR/.privacy-deny.txt" | paste -sd'|' - || true)"
    if [[ -n "$extra_pat" ]]; then
      pattern="${pattern}|${extra_pat}"
    fi
  fi

  if command -v git >/dev/null 2>&1 && [[ -d .git ]]; then
    matches="$(git ls-files -co --exclude-standard \
      | grep -v -E '^(\.env$|\.env\.|\.privacy-deny\.txt$|\.deploy\.macmini\.local$|share-bundle/|deploy/.*\.shortcut$|\.data/)' \
      | grep -v -E '\.(sql|gz|png|jpg|jpeg|webp|ttf|ico|woff2?)$' \
      | while IFS= read -r f; do
          [[ -f "$f" ]] || continue
          grep -nH -E "$pattern" "$f" | grep -v -E "$allow_pattern" || true
        done)"
  else
    matches="$(grep -rnE "$pattern" . \
      --exclude-dir=.git \
      --exclude-dir=node_modules \
      --exclude-dir=.data \
      --exclude-dir=share-bundle \
      --exclude='.env' \
      --exclude='.env.*' \
      --exclude='.privacy-deny.txt' \
      --exclude='.deploy.macmini.local' \
      --exclude='*.sql' \
      --exclude='*.gz' \
      --exclude='*.shortcut' \
      --exclude='*.png' \
      --exclude='*.ttf' | grep -v -E "$allow_pattern" || true)"
  fi

  if [[ -n "$matches" ]]; then
    echo "FAIL: Potential sensitive info detected:" >&2
    echo "$matches" >&2
    return 1
  fi
  echo "PASS: No personal IPs, emails, local paths, private mirror domains, or API tokens found."
}

export_public_db() {
  local out_path="$1"
  mkdir -p "$(dirname "$out_path")"
  if ! command -v docker >/dev/null 2>&1; then
    echo "Error: docker CLI not found. Run --db-only on the server hosting PostgreSQL (e.g. Mac mini)." >&2
    exit 1
  fi
  local compose_args=(-f docker-compose.yml)
  if [[ -f docker-compose.macmini.yml ]]; then
    compose_args+=(-f docker-compose.macmini.yml)
  fi

  local public_tables=(
    sources
    articles
    editorial_overrides
    publications
    pool_search
    evobio_custom_journals
    evobio_paper_metadata
    evobio_paper_enrichment
    evobio_research_relevance
    evobio_research_topics
    evobio_article_topics
    evobio_topic_cooccurrence
    evobio_topic_baselines
    evobio_software_packages
    evobio_data_resources
    evobio_focal_labs
  )
  local table_flags=()
  for t in "${public_tables[@]}"; do
    table_flags+=(-t "$t")
  done

  echo "==> Exporting ONLY public scholarly tables to $out_path ..."
  echo "    Excluded private tables: bookmarks, clips, notes, projects, feedback, calibration, archive_entries, github_star_accounts, receipts, budgets, hot_items, hot_feeds, admin_*"
  {
    printf '%s\n' "BEGIN;"
    printf '%s\n' "SET session_replication_role = 'replica';"
    docker compose "${compose_args[@]}" exec -T db \
      pg_dump -U aihot -d aihot --data-only --no-owner --no-privileges --column-inserts --rows-per-insert=200 --on-conflict-do-nothing "${table_flags[@]}"
    cat <<'SQL'
UPDATE articles SET grouping_receipt_id = NULL WHERE grouping_receipt_id IS NOT NULL;
UPDATE evobio_software_packages SET starred_by = '{}';
UPDATE evobio_focal_labs SET relevance_to_me = NULL;
UPDATE sources SET config = config - 'headers' - 'token' - 'apiKey' - 'api_key', last_error = NULL;
SET session_replication_role = 'origin';
COMMIT;
SQL
  } | gzip -9 > "$out_path"

  ls -lh "$out_path"
  echo "Done. Share this sanitized public literature seed alongside the clean code bundle."
}

build_clean_bundle() {
  run_privacy_check
  local out_dir="$ROOT_DIR/share-bundle"
  mkdir -p "$out_dir"
  local archive="$out_dir/evobioradar-share-clean.tar.gz"
  echo "==> Creating clean code archive: $archive"
  local root_sql_excludes=()
  local env_excludes=()
  local f
  for f in ./*.sql ./*.sql.gz; do
    [[ -e "$f" ]] && root_sql_excludes+=(--exclude="$f")
  done
  for f in ./.env ./.env.*; do
    [[ -e "$f" && "$f" != "./.env.example" ]] && env_excludes+=(--exclude="$f")
  done
  COPYFILE_DISABLE=1 tar -czf "$archive" \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./apps/web/node_modules' \
    --exclude='./apps/web/build' \
    --exclude='./apps/web/.react-router' \
    --exclude='./.data' \
    --exclude='./.env' \
    --exclude='./.env.local' \
    --exclude='./.env.production' \
    ${env_excludes[@]+"${env_excludes[@]}"} \
    --exclude='./.privacy-deny.txt' \
    --exclude='./.deploy.macmini.local' \
    --exclude='./GEMINI.md' \
    --exclude='./AGENTS.local.md' \
    --exclude='./CLAUDE.local.md' \
    --exclude='./share-bundle' \
    --exclude='./deploy/*.shortcut' \
    ${root_sql_excludes[@]+"${root_sql_excludes[@]}"} \
    --exclude='*.sql.gz' \
    --exclude='*.sql.bak' \
    --exclude='*.tar.gz' \
    --exclude='__pycache__' \
    --exclude='*.pyc' \
    --exclude='*.pyo' \
    --exclude='.DS_Store' \
    --exclude='._*' \
    .

  if ! tar -tzf "$archive" | grep -q '0365_evobio_hot_items_content_md.sql'; then
    echo "Error: migration 0365_evobio_hot_items_content_md.sql missing from archive!" >&2
    exit 1
  fi

  if tar -tzf "$archive" | grep -Eq '^\./(GEMINI\.md|AGENTS\.local\.md|CLAUDE\.local\.md)$'; then
    echo "Error: local agent rule file leaked into clean share archive!" >&2
    exit 1
  fi

  ls -lh "$archive"
  if [[ -n "$WITH_DB" ]]; then
    if [[ ! -f "$WITH_DB" ]]; then
      echo "Error: --with-db file not found: $WITH_DB" >&2
      exit 1
    fi
    local dest="$out_dir/$(basename "$WITH_DB")"
    if [[ "$(cd "$(dirname "$WITH_DB")" && pwd)/$(basename "$WITH_DB")" != "$dest" ]]; then
      cp "$WITH_DB" "$dest"
    fi
    ls -lh "$dest"
    echo "==> Recipient restore steps (after starting docker compose once so migrations finish):"
    echo "    gunzip -c $(basename "$dest") | docker compose exec -T db psql -U aihot -d aihot"
  fi
  echo "PASS: Clean share bundle ready in share-bundle/."
}

case "$MODE" in
  check)
    run_privacy_check
    ;;
  db-only)
    export_public_db "$DB_OUT"
    ;;
  bundle)
    build_clean_bundle
    ;;
esac
