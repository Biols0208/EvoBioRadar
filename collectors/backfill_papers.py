#!/usr/bin/env python3
"""Month-by-month stratified backfill of core evolutionary biology & bioinformatics papers from Europe PMC.

Unlike a single newest-first query (which fills --limit from only the latest ~10 days), this script
iterates calendar month by calendar month so every historical month receives even coverage.
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import json
import sys
import urllib.error
import urllib.parse
from typing import Any

from common import http_get_text, normalize_doi, push_items

SOURCE_ID = "external-pubmed"
SOURCE_NAME = "PubMed · 自定义检索推送"
CORE_ISSNS = [
    "0737-4038",  # MBE
    "1759-6653",  # GBE
    "0014-3820",  # Evolution
    "2056-3744",  # Evolution Letters
    "1063-5157",  # Systematic Biology
    "0962-1083",  # Molecular Ecology
    "1088-9051",  # Genome Research
    "1367-4803",  # Bioinformatics
    "2041-210X",  # Methods in Ecology and Evolution
    "2047-217X",  # GigaScience
    "1467-5463",  # Briefings in Bioinformatics
    "0044-8486",  # Aquaculture
    "1753-5131",  # Reviews in Aquaculture
    "1755-098X",  # Molecular Ecology Resources
    "1752-4571",  # Evolutionary Applications
    "1553-7390",  # PLOS Genetics
    "0016-6731",  # Genetics
    "2160-1836",  # G3: Genes|Genomes|Genetics
    "1759-8753",  # Mobile DNA
    "0018-067X",  # Heredity
    "1010-061X",  # Journal of Evolutionary Biology
    "1055-7903",  # Molecular Phylogenetics and Evolution
]


def iter_months(end_date: dt.date, months: int) -> list[tuple[dt.date, dt.date, str]]:
    """Return (start, end, 'YYYY-MM') tuples from newest month back `months` months."""
    out: list[tuple[dt.date, dt.date, str]] = []
    year, month = end_date.year, end_date.month
    for i in range(months):
        last_day = calendar.monthrange(year, month)[1]
        start = dt.date(year, month, 1)
        end = end_date if i == 0 else dt.date(year, month, last_day)
        out.append((start, end, f"{year:04d}-{month:02d}"))
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    return out


def fetch_epmc_page(query: str, page_size: int = 25, sort: str = "P_PDATE_D desc") -> dict[str, Any]:
    params = urllib.parse.urlencode(
        {
            "query": query,
            "resultType": "core",
            "pageSize": str(page_size),
            "sort": sort,
            "format": "json",
        }
    )
    url = f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?{params}"
    return json.loads(http_get_text(url, timeout=30, accept="application/json"))


def to_item(hit: dict[str, Any], today: dt.date) -> dict[str, Any] | None:
    title = str(hit.get("title") or "").strip().rstrip(".")
    if not title:
        return None
    doi = normalize_doi(hit.get("doi"))
    pmid = str(hit.get("pmid") or "").strip() or None
    url = f"https://doi.org/{doi}" if doi else (f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else None)
    if not url:
        return None
    pub_date = str(hit.get("firstPublicationDate") or "").strip() or None
    is_historical = False
    if pub_date and len(pub_date) == 10:
        try:
            is_historical = (today - dt.date.fromisoformat(pub_date)).days > 14
        except ValueError:
            is_historical = False
    raw: dict[str, Any] = {
        "doi": doi,
        "pmid": pmid,
        "journal": str(hit.get("journalTitle") or "").strip() or None,
        "backfill": True,
    }
    if is_historical:
        raw["_aihot"] = {"backfill": True}
    return {
        "externalId": str(hit.get("id") or doi or pmid),
        "title": title,
        "url": url,
        "author": str(hit.get("authorString") or "").strip() or None,
        "summary": str(hit.get("abstractText") or "").strip() or None,
        "publishedAt": f"{pub_date}T00:00:00+00:00" if pub_date and len(pub_date) == 10 else pub_date,
        "raw": raw,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Month-by-month stratified backfill of evolutionary biology papers from Europe PMC."
    )
    parser.add_argument("--months", type=int, default=24, help="Past calendar months to cover (1..36, default: 24)")
    parser.add_argument("--limit", type=int, default=240, help="Total max papers when --per-month is omitted (default: 240)")
    parser.add_argument("--per-month", type=int, default=0, help="Papers to fetch per month (overrides --limit auto split)")
    parser.add_argument(
        "--sort",
        choices=["impact", "date"],
        default="impact",
        help="impact: top cited for older months, newest for last 2 months; date: newest in each month",
    )
    parser.add_argument("--dry-run", action="store_true", help="Preview fetched papers without pushing")
    parser.add_argument("--api-base", default=None, help="Override EVOBIORADAR_API_URL")
    parser.add_argument(
        "--delay",
        type=float,
        default=-1.0,
        help="Seconds to pause between 50-item push batches (-1 = auto pace under INGEST_RATE_LIMIT=10/min when >10 batches; 0 = no delay)",
    )
    args = parser.parse_args(argv)

    months = max(1, min(args.months, 36))
    per_month = args.per_month if args.per_month > 0 else max(1, round(max(1, min(args.limit, 1000)) / months))
    per_month = min(per_month, 100)
    today = dt.date.today()
    issn_clause = " OR ".join(f"ISSN:{i}" for i in CORE_ISSNS)

    items: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, (start, end, label) in enumerate(iter_months(today, months)):
        sort_expr = "P_PDATE_D desc" if (args.sort == "date" or idx < 2) else "CITED desc"
        query = f"({issn_clause}) AND FIRST_PDATE:[{start.isoformat()} TO {end.isoformat()}]"
        try:
            data = fetch_epmc_page(query, page_size=per_month, sort=sort_expr)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"[{label}] Europe PMC fetch failed: {exc}", file=sys.stderr)
            continue
        hits = list(((data.get("resultList") or {}).get("result")) or [])
        month_added = 0
        for hit in hits:
            item = to_item(hit, today)
            if not item or item["externalId"] in seen_ids:
                continue
            seen_ids.add(item["externalId"])
            items.append(item)
            month_added += 1
        print(f"[{label}] fetched {month_added} papers (sort={sort_expr})")

    print(f"[backfill] Total collected across {months} months: {len(items)} papers (~{per_month}/month).")
    total_batches = (len(items) + 49) // 50
    effective_delay = args.delay if args.delay >= 0 else (6.2 if total_batches > 10 else 0.0)
    if not args.dry_run and effective_delay > 0:
        print(
            f"[backfill] Auto-pacing {total_batches} batches with {effective_delay:.1f}s delay "
            f"to stay under default INGEST_RATE_LIMIT=10/min (pass --delay 0 if you raised INGEST_RATE_LIMIT).",
            flush=True,
        )
    push_items(SOURCE_ID, SOURCE_NAME, items, api_base=args.api_base, dry_run=args.dry_run, batch_delay=effective_delay)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
