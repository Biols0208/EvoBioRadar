"""Collect recently released reference genomes from NCBI Datasets v2 REST API.

Usage:
    python3 collectors/ncbi_datasets.py --dry-run
    INGEST_TOKEN=... python3 collectors/ncbi_datasets.py --taxons 7898,7742 --days 30
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import urllib.parse
from typing import Any

from common import http_get_text, push_items

DATASETS_API = "https://api.ncbi.nlm.nih.gov/datasets/v2/genome/taxon"


def _format_bp(value: Any) -> str | None:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f} Mb"
    if n >= 1_000:
        return f"{n / 1_000:.1f} kb"
    return f"{n} bp"


def collect_ncbi_genomes(
    taxons: list[str],
    *,
    days: int = 30,
    page_size: int = 15,
    reference_only: bool = True,
) -> list[dict[str, Any]]:
    since = f"{(dt.date.today() - dt.timedelta(days=max(1, days))).isoformat()}T00:00:00Z"
    api_key = os.environ.get("NCBI_API_KEY", "").strip()
    seen: set[str] = set()
    items: list[dict[str, Any]] = []

    for taxid in taxons:
        taxid = taxid.strip()
        if not taxid:
            continue
        params: list[tuple[str, str]] = [
            ("page_size", str(max(1, min(page_size, 50)))),
            ("filters.assembly_level", "chromosome"),
            ("filters.assembly_level", "complete_genome"),
            ("filters.first_release_date", since),
        ]
        if reference_only:
            params.append(("filters.reference_only", "true"))
        if api_key:
            params.append(("api_key", api_key))
        url = f"{DATASETS_API}/{urllib.parse.quote(taxid)}/dataset_report?{urllib.parse.urlencode(params)}"
        payload = json.loads(http_get_text(url, accept="application/json"))
        for rep in payload.get("reports", []):
            acc = str(rep.get("accession") or "").strip()
            if not acc or acc in seen:
                continue
            seen.add(acc)
            org = rep.get("organism") or {}
            sci_name = str(org.get("organism_name") or "Unknown species").strip()
            common = str(org.get("common_name") or "").strip()
            info = rep.get("assembly_info") or {}
            stats = rep.get("assembly_stats") or {}
            level = str(info.get("assembly_level") or "unknown").strip()
            release_date = str(info.get("release_date") or "").strip() or None
            bioproject = str(info.get("bioproject_accession") or "").strip() or None
            submitter = str(info.get("submitter") or "").strip() or None
            n50 = _format_bp(stats.get("contig_n50"))
            total_len = _format_bp(stats.get("total_sequence_length"))

            label = f"{sci_name}（{common}）" if common else sci_name
            metrics = [m for m in [f"级别 {level}", f"总长 {total_len}" if total_len else None, f"Contig N50 {n50}" if n50 else None, f"BioProject {bioproject}" if bioproject else None] if m]
            title = f"[NCBI 参考基因组] {label} · {acc} ({level})"
            summary = f"NCBI Assembly 发布 {label} 高质量基因组（{acc}），" + "，".join(metrics) + (f"，提交方：{submitter}。" if submitter else "。")
            items.append(
                {
                    "title": title[:240],
                    "url": f"https://www.ncbi.nlm.nih.gov/datasets/genome/{acc}/",
                    "publishedAt": release_date,
                    "author": submitter,
                    "summary": summary,
                    "raw": {
                        "channel": "ncbi_datasets",
                        "repository": "NCBI Assembly",
                        "resourceType": "reference_genome",
                        "accession": acc,
                        "bioproject": bioproject,
                        "organism": sci_name,
                        "assemblyLevel": level,
                        "taxid": taxid,
                        "summary": summary,
                    },
                }
            )
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description="Push newly released NCBI Datasets genomes to EvoBioRadar.")
    ap.add_argument("--taxons", default="7898,7742", help="Comma-separated NCBI taxonomy IDs (default: Actinopterygii,Vertebrata).")
    ap.add_argument("--days", type=int, default=30, help="Lookback window in days.")
    ap.add_argument("--page-size", type=int, default=15, help="Max genomes per taxon.")
    ap.add_argument("--limit", type=int, default=None, help="Alias for --page-size (optional).")
    ap.add_argument("--api-base", default=None, help="Override EVOBIORADAR_API_URL.")
    ap.add_argument("--include-non-reference", action="store_true", help="Include non-reference assemblies.")
    ap.add_argument("--dry-run", action="store_true", help="Print discovered genomes without pushing.")
    args = ap.parse_args()
    taxons = [t.strip() for t in args.taxons.split(",") if t.strip()]
    page_size = args.limit if args.limit is not None else args.page_size
    page_size = max(1, min(100, page_size))
    items = collect_ncbi_genomes(
        taxons,
        days=args.days,
        page_size=page_size,
        reference_only=not args.include_non_reference,
    )
    push_items("external-ncbi-datasets", "NCBI Datasets · 新发布参考基因组", items, api_base=args.api_base, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
