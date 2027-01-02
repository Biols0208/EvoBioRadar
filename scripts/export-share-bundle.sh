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
    publications
    pool_search
    evobio_custom_journals
    evobio_research_topics
    evobio_paper_metadata
    evobio_paper_enrichment
    evobio_article_topics
    evobio_topic_cooccurrence
    evobio_topic_baselines
    evobio_software_packages
    evobio_software_mentions
    evobio_data_resources
    evobio_focal_labs
  )
  local table_flags=()
  for t in "${public_tables[@]}"; do
    table_flags+=(-t "$t")
  done

  local tmp_db="aihot_seed_export_tmp_$$"
  cleanup_tmp_db() {
    docker compose "${compose_args[@]}" exec -T db \
      psql -U aihot -d postgres -c "DROP DATABASE IF EXISTS ${tmp_db} WITH (FORCE);" >/dev/null 2>&1 || true
  }
  trap cleanup_tmp_db EXIT INT TERM

  echo "==> Preparing isolated temp DB (${tmp_db}) for pre-dump sanitization..."
  docker compose "${compose_args[@]}" exec -T db \
    psql -v ON_ERROR_STOP=1 -U aihot -d postgres \
    -c "DROP DATABASE IF EXISTS ${tmp_db} WITH (FORCE);" \
    -c "CREATE DATABASE ${tmp_db};" >/dev/null

  {
    docker compose "${compose_args[@]}" exec -T db \
      pg_dump -U aihot -d aihot --section=pre-data --no-owner --no-privileges "${table_flags[@]}"
    docker compose "${compose_args[@]}" exec -T db \
      pg_dump -U aihot -d aihot --section=data --no-owner --no-privileges "${table_flags[@]}"
  } | docker compose "${compose_args[@]}" exec -T db psql -v ON_ERROR_STOP=1 -q -U aihot -d "${tmp_db}" >/dev/null

  docker compose "${compose_args[@]}" exec -T db psql -v ON_ERROR_STOP=1 -q -U aihot -d "${tmp_db}" <<'CLEAN_SQL' >/dev/null
-- 1. Drop non-public publications and any articles from private/manual import sources or without a public publication row.
DELETE FROM publications WHERE visibility <> 'public';
DELETE FROM pool_search ps
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = ps.article_id AND p.visibility = 'public')
     OR EXISTS (SELECT 1 FROM articles a WHERE a.id = ps.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
DELETE FROM evobio_article_topics t
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = t.article_id AND p.visibility = 'public')
     OR EXISTS (SELECT 1 FROM articles a WHERE a.id = t.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
DELETE FROM evobio_paper_enrichment e
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = e.article_id AND p.visibility = 'public')
     OR EXISTS (SELECT 1 FROM articles a WHERE a.id = e.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
DELETE FROM evobio_paper_metadata m
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = m.article_id AND p.visibility = 'public')
     OR EXISTS (SELECT 1 FROM articles a WHERE a.id = m.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
DELETE FROM publications p
  WHERE EXISTS (SELECT 1 FROM articles a WHERE a.id = p.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
UPDATE evobio_data_resources d SET article_id = NULL
  WHERE article_id IS NOT NULL AND (
    NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = d.article_id AND p.visibility = 'public')
    OR EXISTS (SELECT 1 FROM articles a WHERE a.id = d.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'))
  );
DELETE FROM evobio_software_mentions sm
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = sm.article_id AND p.visibility = 'public')
     OR EXISTS (SELECT 1 FROM articles a WHERE a.id = sm.article_id AND (a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted'));
UPDATE evobio_software_packages s SET
  starred_by = '{}',
  latest_article_id = CASE WHEN latest_article_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = s.latest_article_id AND p.visibility = 'public') THEN NULL ELSE latest_article_id END,
  discovered_from_article_id = CASE WHEN discovered_from_article_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = s.discovered_from_article_id AND p.visibility = 'public') THEN NULL ELSE discovered_from_article_id END;
DELETE FROM articles a
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = a.id AND p.visibility = 'public')
     OR a.source_id LIKE 'manual-%'
     OR a.source_id = 'evobio-hot-promoted';
DELETE FROM sources s
  WHERE (s.id LIKE 'manual-%' OR s.id = 'evobio-hot-promoted')
    AND NOT EXISTS (SELECT 1 FROM articles a WHERE a.source_id = s.id);

-- 2. Scrub unpermitted fulltext, media, x_post, and raw payload fields on surviving public articles.
UPDATE articles a SET
  grouping_receipt_id = NULL,
  body_html = CASE WHEN EXISTS (SELECT 1 FROM sources s WHERE s.id = a.source_id AND s.site_fulltext = true) THEN a.body_html ELSE NULL END,
  body_text = CASE WHEN EXISTS (SELECT 1 FROM sources s WHERE s.id = a.source_id AND s.site_fulltext = true) THEN a.body_text ELSE NULL END,
  media = '[]'::jsonb,
  x_post = NULL,
  raw = CASE
    WHEN a.raw IS NULL THEN NULL
    ELSE jsonb_strip_nulls(jsonb_build_object(
      'doi', a.raw->>'doi',
      'pmid', a.raw->>'pmid',
      'journal', a.raw->>'journal',
      'issn', a.raw->>'issn',
      'citedByCount', a.raw->'citedByCount'
    ))
  END;
UPDATE evobio_paper_metadata m SET linked_article_id = NULL
  WHERE linked_article_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM articles a WHERE a.id = m.linked_article_id);
UPDATE evobio_focal_labs SET relevance_to_me = NULL;
UPDATE sources SET
  config = coalesce(config, '{}'::jsonb) - 'headers' - 'token' - 'apiKey' - 'api_key' - 'authorization' - 'Authorization' - 'secret' - 'password',
  last_error = NULL;

-- 3. Hard verification assertion before dump.
DO $$
DECLARE
  leaked_non_public int;
  leaked_manual int;
BEGIN
  SELECT count(*) INTO leaked_non_public
  FROM articles a
  WHERE NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = a.id AND p.visibility = 'public');
  SELECT count(*) INTO leaked_manual
  FROM articles a
  WHERE a.source_id LIKE 'manual-%' OR a.source_id = 'evobio-hot-promoted';
  IF leaked_non_public > 0 OR leaked_manual > 0 THEN
    RAISE EXCEPTION 'Seed sanitization failed: non_public=%, manual=%', leaked_non_public, leaked_manual;
  END IF;
END $$;
CLEAN_SQL

  echo "==> Exporting sanitized public scholarly tables (topological order, no superuser required) to $out_path ..."
  echo "    Excluded private tables: editorial_overrides, evobio_research_relevance, bookmarks, clips, notes, projects, feedback, calibration, archive_entries, github_star_accounts, receipts, budgets, hot_items, hot_feeds, admin_*"
  {
    printf '%s\n' "-- EvoBioRadar sanitized public literature seed (zero privileges required)"
    printf '%s\n' "BEGIN;"
    for t in "${public_tables[@]}"; do
      docker compose "${compose_args[@]}" exec -T db \
        pg_dump -U aihot -d "${tmp_db}" --data-only --no-owner --no-privileges --column-inserts --rows-per-insert=200 --on-conflict-do-nothing -t "$t"
    done
    printf '%s\n' "COMMIT;"
  } | gzip -9 > "$out_path"

  cleanup_tmp_db
  trap - EXIT INT TERM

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

  local archive_list latest_core_mig latest_mod_mig req_mig
  archive_list="$(tar -tzf "$archive")"
  latest_core_mig="$(ls -1 database/migrations/*.sql | sort | tail -n 1)"
  latest_mod_mig="$(ls -1 modules/evobio/migrations/*.sql | sort | tail -n 1)"
  for req_mig in "$latest_core_mig" "$latest_mod_mig"; do
    if [[ -n "$req_mig" ]] && ! printf '%s\n' "$archive_list" | grep -Fq "$req_mig"; then
      echo "Error: latest migration $req_mig missing from archive!" >&2
      exit 1
    fi
  done

  if printf '%s\n' "$archive_list" | grep -Eq '^\./(GEMINI\.md|AGENTS\.local\.md|CLAUDE\.local\.md)$'; then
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
    echo "    gunzip -c $(basename "$dest") | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U aihot -d aihot"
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
